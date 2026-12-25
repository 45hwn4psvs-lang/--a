// Repro za pregled 809e6f1 (Opus pregled 3). Testovi PROLAZE jer potvrđuju sadašnje (pogrešno) ponašanje.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { HttpGreska } from '../src/portovi/http.js';
import { TaxCoreProvider } from '../src/provajderi/taxcore-provider.js';
import { FiscalService, type OpcijeServisa } from '../src/servis/fiscal-service.js';
import { json, MemorijskeTajne } from '../src/testing.js';
import { LOZINKA, odgovorIzdat, ODGOVOR_STATUS, PAK, PFX } from './fiksture/pfr.js';
import { zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje } from './fiksture/servis.js';
import { lazniVpfr } from './fiksture/vpfr.js';
import { emostMesto } from './fiksture.js';

const MIN = 120_000;
const MINUT = 60_000;
type Okruzenje = Awaited<ReturnType<typeof okruzenje>>;

async function greska(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return jeFiskalnaGreska(e) ? `${e.kod}: ${e.message}` : String(e);
  }
  return 'bez greške';
}
function drugaInstanca(o: Okruzenje, p: Partial<OpcijeServisa> = {}): FiscalService {
  return new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', ...p });
}
const fiskalizovani = (o: Okruzenje) => o.outbox.dogadjaji.filter((d) => d.vrsta === 'racun.fiskalizovan');

describe('R3-1 sandbox: svaka vrsta postaje Training (uzorci PP/RP/AP nemogući kroz esir-servis)', () => {
  it('Normal, Proforma i Advance na mestu `proba` idu PFR-u kao Training', async () => {
    const o = await okruzenje({ mesta: [emostMesto()] }); // okruzenje: 'proba'
    lazniVpfr(o);
    const tipovi: string[] = [];
    for (const [k, vrsta] of [['n', 'Normal'], ['p', 'Proforma'], ['a', 'Advance']] as const) {
      const z = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: k, porudzbina: `P-${k}` }), { vrsta });
      tipovi.push(`${vrsta}->${z.vrsta}/${z.rezultat?.brojac}`);
    }
    console.log('R3-1', tipovi);
    const posts = o.http.zahtevi.filter((z) => z.metod === 'POST').map((z) => (JSON.parse(z.telo ?? '{}') as { invoiceType: string }).invoiceType);
    expect(posts).toEqual(['Training', 'Training', 'Training']);
  });
});

describe('R3-2 ranijiSprecavaSlanje: nejasan GET ranijeg zapisa drži zamenu u NOT_FISCALIZED zauvek, bez alarma', () => {
  it('zamena posle 503 nikad se ne pošalje i nikad ne eskalira', async () => {
    const o = await okruzenje();
    let getStari = 'null';
    let post = 0;
    let stariReq = '';
    o.http.uvek((z) => {
      if (z.metod === 'POST') {
        post++;
        if (post === 1) {
          stariReq = z.zaglavlja['RequestId'] ?? '';
          return new HttpGreska('posle_slanja', 'timeout', 'rok');
        }
        if (post === 2) return new HttpGreska('pre_slanja', 'mreza', 'ECONNREFUSED');
        return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${post}` }));
      }
      if (z.url.includes('/invoices/')) {
        if (z.zaglavlja['RequestId'] === stariReq) return getStari === '500' ? json(500, {}) : json(200, 'null');
        return json(200, 'null');
      }
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev()); // k1: timeout
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    expect((await o.servis.otkazi('k1')).stanje).toBe('OTKAZAN');
    const k2 = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })); // greška pre slanja → NOT_FISCALIZED
    expect(k2.stanje).toBe('NOT_FISCALIZED');
    getStari = '500'; // GET po RequestId-u k1 od sada nejasan (5xx ili neispravno telo, kao debug.txt)
    const getPre = o.http.zahtevi.filter((z) => z.url.includes('/invoices/')).length;
    for (let i = 0; i < 40; i++) {
      o.sat.pomeri(5 * MINUT); // 200 min ukupno (> 2 h ograničenja)
      await o.servis.obradiNaCekanju();
    }
    const z = (await o.servis.zapis('k2'))!;
    const getovi = o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length - getPre;
    console.log('R3-2', { stanje: z.stanje, razlozi: z.razlozi.map((r) => r.kod), post, getovaZa40Obilazaka: getovi, alarmi: o.log.zapisi.filter((x) => x.polja?.['alarm']).length });
    expect(z.stanje).toBe('NOT_FISCALIZED');
    expect(z.razlozi).toEqual([]);
    expect(post).toBe(2);
    expect(getovi).toBeGreaterThanOrEqual(40); // GET na svakom obilasku, bez odlaganja
  });
});

describe('R3-3 storno originala dok važi duplikat: zalihe se vraćaju, a prodaju dalje drži duplikat bez razduženja', () => {
  it('fantomski povrat robe', async () => {
    const o = await okruzenje();
    lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 3 * MIN, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    await o.servis.obradiNaCekanju(); // pokušaj 2 izdat
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera(); // pokušaj 1 kasno potpisan → duplikat
    const z = (await o.servis.zapis('k1'))!;
    const d = (await o.skladiste.sviZapisi()).find((x) => x.duplikatOd === z.id)!;
    expect(d).toBeDefined();
    await o.servis.storno(z.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'dupli račun' }); // operater stornira ORIGINAL
    const storno = o.outbox.dogadjaji.find((x) => x.vrsta === 'storno.izvrsen')!;
    const ponovo = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }));
    console.log('R3-3', {
      razduzeno: fiskalizovani(o).map((x) => [x.pfrBroj, x.razduziZalihe]),
      storno: [storno.pfrBroj, storno.razduziZalihe],
      prodajuDrzi: [ponovo.id === d.id ? 'duplikat' : ponovo.id === z.id ? 'original' : 'nov', ponovo.stanje],
    });
    expect(fiskalizovani(o)).toHaveLength(1);
    expect(storno.razduziZalihe).toBe(true);
    expect(ponovo.id).toBe(d.id);
  });

  it('refundacija duplikata objavljuje `refundacija.izvrsena` (događaj za isplatu), samo bez zaliha', async () => {
    const o = await okruzenje();
    lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 3 * MIN, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    await o.servis.obradiNaCekanju();
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera();
    const d = (await o.skladiste.sviZapisi()).find((x) => x.duplikatOd !== undefined)!;
    await o.servis.refundiraj(d.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } });
    const ev = o.outbox.dogadjaji.filter((x) => x.vrsta === 'refundacija.izvrsena');
    console.log('R3-3b', ev.map((x) => ({ vrsta: x.vrsta, razduziZalihe: x.razduziZalihe, polja: Object.keys(x) })));
    expect(ev).toHaveLength(1);
    expect(ev[0]!.razduziZalihe).toBe(false);
  });
});

describe('R3-4 trka: naknadna provera i nov ključ iste prodaje', () => {
  it('oba računa FISCALIZED, oba objavljena, zamena nije označena kao duplikat', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 25 * MINUT, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev()); // k1: timeout, PU ga potpiše tek posle 25 min (E-08)
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.otkazi('k1');
    o.sat.pomeri(16 * MINUT); // t = 20 min: k1 još nije vidljiv kod PU
    const w = drugaInstanca(o);
    const rezervisi = o.skladiste.rezervisiKljuc.bind(o.skladiste);
    let jednom = true;
    o.skladiste.rezervisiKljuc = async (kljuc, hes, id) => {
      const r = await rezervisi(kljuc, hes, id);
      if (jednom && kljuc.endsWith('#0.1')) {
        jednom = false;
        // Između GET-a API-ja („ne postoji“) i upisa novog zapisa: PFR potpiše k1, worker uradi naknadnu proveru.
        o.sat.pomeri(6 * MINUT);
        console.log('R3-4 naknadna', await w.naknadnaProvera());
      }
      return r;
    };
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    const a = (await o.servis.zapis('k1'))!;
    console.log('R3-4', {
      puRacuni: pfr.svi(),
      k1: [a.stanje, a.razlozi.map((r) => r.kod)],
      k2: [b.stanje, b.razlozi.map((r) => r.kod), b.duplikatOd],
      fiskalizovan: fiskalizovani(o).map((x) => x.pfrBroj),
    });
    expect([a.stanje, b.stanje]).toEqual(['FISCALIZED', 'FISCALIZED']);
    expect(fiskalizovani(o)).toHaveLength(2);
    expect(b.duplikatOd).toBeUndefined();
  });
});

describe('R3-5 posle 401/403 i zamene sertifikata prodaja je blokirana zauvek (izlaz je samo `odbaci`)', () => {
  it('PRODAJA_ZAUZETA i posle 8 dana i naknadnih provera', async () => {
    const o = await okruzenje();
    const tajne = new MemorijskeTajne().postavi(MESTO.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
    const emost = new TaxCoreProvider({ skladiste: o.skladiste, http: o.http, tajne, log: o.log, sat: o.sat });
    const s = drugaInstanca(o, { emost });
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    expect((await s.izdaj(zahtev())).stanje).toBe('REJECTED');
    tajne.postavi(MESTO.sertifikatRef, { pfx: new Uint8Array([7, 7, 7]), lozinka: LOZINKA, pak: PAK }); // nov sertifikat
    const g1 = await greska(s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })));
    for (let i = 0; i < 8; i++) {
      o.sat.pomeri(24 * 60 * MINUT);
      await s.naknadnaProvera();
    }
    const g2 = await greska(s.izdaj(zahtev({ kljucIdempotentnosti: 'k3' })));
    console.log('R3-5', { g1, g2, alarmi: o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']) });
    expect(g1).toMatch(/^PRODAJA_ZAUZETA/);
    expect(g2).toMatch(/^PRODAJA_ZAUZETA/);
    // Jedini izlaz je odbaci (nema ga u esir-servis API-ju).
    await s.odbaci('k1', { operater: 'ana', razlog: 'nov sertifikat' });
    expect((await s.izdaj(zahtev({ kljucIdempotentnosti: 'k4' }))).stanje).toBe('REJECTED'); // 403 i dalje u lažnom PFR-u, ali poslato
  });
});

describe('R3-6 PRODAJA_ZAUZETA nosi i trajno („drugi sadržaj“) i prolazno („ponovite kasnije“)', () => {
  it('isti kod, bez Retry-After i bez razlike za klijenta', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return json(500, {});
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    const prolazno = await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })));
    const o2 = await okruzenje();
    lazniVpfr(o2);
    await o2.servis.izdaj(zahtev());
    const trajno = await greska(o2.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2', stavke: [zahtev().stavke[0]!], ocekivaniIznos: zahtev().stavke[0]!.cena * 2 as never, placanja: [{ naziv: 'Kartica (banka)', iznos: zahtev().stavke[0]!.cena * 2 as never }] })));
    console.log('R3-6', { prolazno, trajno });
    expect(prolazno.split(':')[0]).toBe(trajno.split(':')[0]);
  });
});

describe('R3-2b ranijiSprecavaSlanje posle zamene sertifikata', () => {
  it('zamena u NOT_FISCALIZED se nikad ne pošalje, bez alarma i bez ograničenja od 2 h', async () => {
    const o = await okruzenje();
    const tajne = new MemorijskeTajne().postavi(MESTO.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
    const emost = new TaxCoreProvider({ skladiste: o.skladiste, http: o.http, tajne, log: o.log, sat: o.sat });
    const s = drugaInstanca(o, { emost });
    let post = 0;
    o.http.uvek((z) => {
      if (z.metod === 'POST') {
        post++;
        if (post === 1) return new HttpGreska('posle_slanja', 'timeout', 'rok');
        if (post === 2) return new HttpGreska('pre_slanja', 'mreza', 'ECONNREFUSED');
        return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${post}` }));
      }
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    await s.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await s.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    expect((await s.otkazi('k1')).stanje).toBe('OTKAZAN');
    expect((await s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('NOT_FISCALIZED');
    tajne.postavi(MESTO.sertifikatRef, { pfx: new Uint8Array([9, 9, 9]), lozinka: LOZINKA, pak: PAK }); // obnovljen sertifikat
    for (let i = 0; i < 30; i++) {
      o.sat.pomeri(10 * MINUT); // 5 h
      await s.obradiNaCekanju();
    }
    const z = (await s.zapis('k2'))!;
    console.log('R3-2b', { stanje: z.stanje, razlozi: z.razlozi.map((r) => r.kod), post, alarmi: o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']) });
    expect(z.stanje).toBe('NOT_FISCALIZED');
    expect(post).toBe(2);
  });
});

describe('R3-7 posle pune refundacije isti sadržaj pod novim ključem je nov račun (zakasneo replay)', () => {
  it('delimična refundacija ne oslobađa; zbir delimičnih oslobađa i za isti sadržaj', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    const n = a.pripremljen!.stavke.length;
    await o.servis.refundiraj(a.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' }, stavke: [{ stavka: 0, kolicina: a.pripremljen!.stavke[0]!.kolicina }] });
    const posleDelimicne = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    for (let i = 1; i < n; i++) {
      await o.servis.refundiraj(a.rezultat!.pfrBroj, { kljuc: `r${i + 1}`, kupac: { buyerId: '20:AB12345' }, stavke: [{ stavka: i, kolicina: a.pripremljen!.stavke[i]!.kolicina }] });
    }
    const replay = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' })); // isti sadržaj, nov ključ
    console.log('R3-7', { stavki: n, posleDelimicne: posleDelimicne.id === a.id ? 'isti original' : 'nov', replay: [replay.id === a.id ? 'isti' : 'NOV RACUN', replay.stanje, replay.rezultat?.pfrBroj], pu: pfr.svi() });
    expect(posleDelimicne.id).toBe(a.id);
    expect(replay.id).not.toBe(a.id);
    expect(replay.stanje).toBe('FISCALIZED');
  });
});
