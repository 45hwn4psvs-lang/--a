// Regresije iz trećeg Opus pregleda (docs/pregledi/2026-12-25-opus-pregled-3.md). R3-* su repro testovi okrenuti na
// ispravno ponašanje.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { HttpGreska } from '../src/portovi/http.js';
import { TaxCoreProvider } from '../src/provajderi/taxcore-provider.js';
import { FiscalService, type OpcijeServisa } from '../src/servis/fiscal-service.js';
import { kljucProdaje } from '../src/servis/ponavljanje.js';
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
    return jeFiskalnaGreska(e) ? e.kod : String(e);
  }
  return 'bez greške';
}
function drugaInstanca(o: Okruzenje, p: Partial<OpcijeServisa> = {}): FiscalService {
  return new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', ...p });
}
const dogadjaji = (o: Okruzenje, vrsta: string) => o.outbox.dogadjaji.filter((d) => d.vrsta === vrsta);
const fiskalizovani = (o: Okruzenje) => dogadjaji(o, 'racun.fiskalizovan');
const alarmi = (o: Okruzenje) => o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']);
const gets = (o: Okruzenje) => o.http.zahtevi.filter((z) => z.url.includes('/invoices/')).length;

/** Servis sa pravim TaxCoreProvider-om nad tajnama koje test menja (zamena sertifikata). */
async function saTajnama() {
  const o = await okruzenje();
  const tajne = new MemorijskeTajne().postavi(MESTO.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
  const emost = new TaxCoreProvider({ skladiste: o.skladiste, http: o.http, tajne, log: o.log, sat: o.sat });
  const s = drugaInstanca(o, { emost });
  /** Zamena kao u servisu: nova referenca na tajnu, stara ostaje čitljiva. */
  const novaReferenca = () => {
    tajne.postavi('novi', { pfx: new Uint8Array([9, 9, 9]), lozinka: LOZINKA, pak: PAK });
    o.pod.mesta = [{ ...MESTO, sertifikatRef: 'novi' }];
  };
  /** Pogrešna zamena: isti fajl prepisan, stari sertifikat više ne postoji. */
  const prepisi = () => tajne.postavi(MESTO.sertifikatRef, { pfx: new Uint8Array([7, 7, 7]), lozinka: LOZINKA, pak: PAK });
  return { o, s, novaReferenca, prepisi };
}

/** k1 timeout i otkazan; k2 pada pre slanja → NOT_FISCALIZED (zamena koja čeka). */
async function zamenaKojaCeka(o: Okruzenje, s: FiscalService, stanje: { getStari: 'null' | '500' }) {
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
    if (z.url.includes('/invoices/')) return z.zaglavlja['RequestId'] === stariReq && stanje.getStari === '500' ? json(500, {}) : json(200, 'null');
    return json(200, ODGOVOR_STATUS);
  });
  await s.izdaj(zahtev());
  o.sat.pomeri(MIN);
  await s.proveriKodPU('k1');
  o.sat.pomeri(MIN);
  expect((await s.otkazi('k1')).stanje).toBe('OTKAZAN');
  expect((await s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('NOT_FISCALIZED');
  return { post: () => post };
}

describe('R3-1 sandbox šalje traženu vrstu', () => {
  it('Normal, Proforma i Advance na mestu `proba` idu PFR-u kakvi jesu', async () => {
    const o = await okruzenje({ mesta: [emostMesto()] });
    lazniVpfr(o);
    for (const [k, vrsta] of [['n', 'Normal'], ['p', 'Proforma'], ['a', 'Advance']] as const) {
      await o.servis.izdaj(zahtev({ kljucIdempotentnosti: k, porudzbina: `P-${k}` }), { vrsta });
    }
    const posts = o.pozivi().map((z) => (JSON.parse(z.telo ?? '{}') as { invoiceType: string }).invoiceType);
    expect(posts).toEqual(['Normal', 'Proforma', 'Advance']);
  });
});

describe('R3-2 zamena čiji raniji pokušaj ne može da se proveri', () => {
  it('ide u RECONCILING uz alarm, razmake i ograničenje, umesto da tiho ostane NOT_FISCALIZED', async () => {
    const o = await okruzenje();
    const stanje: { getStari: 'null' | '500' } = { getStari: 'null' };
    const { post } = await zamenaKojaCeka(o, o.servis, stanje);
    stanje.getStari = '500';
    const pre = gets(o);
    for (let i = 0; i < 40; i++) {
      o.sat.pomeri(5 * MINUT);
      await o.servis.obradiNaCekanju();
      await o.servis.proveriKodPU('k2');
    }
    const z = (await o.servis.zapis('k2'))!;
    expect(z.stanje).toBe('RECONCILING');
    expect(z.razlozi.map((r) => r.kod)).toEqual(['raniji_neproveren', 'ogranicenje_ponavljanja']);
    expect(alarmi(o).filter((a) => a === 'raniji_neproveren')).toHaveLength(1);
    expect(alarmi(o)).toContain('ogranicenje_ponavljanja');
    expect(post()).toBe(2);
    expect(gets(o) - pre).toBeLessThan(15);
    // Otkazivanje zamene je moguće: njeni pokušaji sigurno nisu kod PU.
    expect((await o.servis.otkazi('k2')).stanje).toBe('OTKAZAN');
  });

  it('kad raniji opet odgovori „ne postoji“, zamena se šalje', async () => {
    const o = await okruzenje();
    const stanje: { getStari: 'null' | '500' } = { getStari: 'null' };
    const { post } = await zamenaKojaCeka(o, o.servis, stanje);
    stanje.getStari = '500';
    o.sat.pomeri(5 * MINUT);
    await o.servis.obradiNaCekanju();
    expect((await o.servis.zapis('k2'))!.stanje).toBe('RECONCILING');
    stanje.getStari = 'null';
    o.sat.pomeri(5 * MINUT);
    await o.servis.proveriKodPU('k2');
    await o.servis.obradiNaCekanju();
    const z = (await o.servis.zapis('k2'))!;
    expect([z.stanje, z.razlozi.map((r) => r.kod), post()]).toEqual(['FISCALIZED', [], 3]);
  });

  it('posle zamene sertifikata (nova referenca) raniji se proverava starim, pa zamena ide', async () => {
    const { o, s, novaReferenca } = await saTajnama();
    const { post } = await zamenaKojaCeka(o, s, { getStari: 'null' });
    novaReferenca();
    o.sat.pomeri(10 * MINUT);
    await s.obradiNaCekanju();
    const z = (await s.zapis('k2'))!;
    expect([z.stanje, post()]).toEqual(['FISCALIZED', 3]);
  });

  it('prepisan sertifikat: zamena ide na proveru uz alarm', async () => {
    const { o, s, prepisi } = await saTajnama();
    const { post } = await zamenaKojaCeka(o, s, { getStari: 'null' });
    prepisi();
    for (let i = 0; i < 30; i++) {
      o.sat.pomeri(10 * MINUT);
      await s.obradiNaCekanju();
      await s.proveriKodPU('k2');
    }
    const z = (await s.zapis('k2'))!;
    expect(z.stanje).toBe('RECONCILING');
    expect(z.razlozi.map((r) => r.kod)).toContain('raniji_neproveren');
    expect(alarmi(o)).toContain('raniji_neproveren');
    expect(post()).toBe(2);
  });
});

/** Prodaja čiji je prvi pokušaj potpisan kasno: original i duplikat kod PU. */
async function saDuplikatom() {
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
  const original = (await o.servis.zapis('k1'))!;
  const duplikat = (await o.skladiste.sviZapisi()).find((x) => x.duplikatOd === original.id)!;
  return { o, original, duplikat };
}

describe('R3-3 storno i refundacija originala dok važi duplikat', () => {
  it('odbijeni su; roba se vraća tek stornom poslednjeg važećeg računa prodaje', async () => {
    const { o, original, duplikat } = await saDuplikatom();
    expect(await greska(o.servis.storno(original.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'dupli račun' }))).toBe('POSTOJI_DUPLIKAT');
    expect(await greska(o.servis.refundiraj(original.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } }))).toBe('POSTOJI_DUPLIKAT');

    await o.servis.storno(duplikat.rezultat!.pfrBroj, { kljuc: 's2', razlog: 'dupli račun' });
    expect(dogadjaji(o, 'storno.izvrsen').map((d) => [d.razduziZalihe, d.duplikatOd])).toEqual([[false, original.id]]);
    await o.servis.storno(original.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'pogrešan' });
    expect(dogadjaji(o, 'storno.izvrsen').map((d) => [d.razduziZalihe, d.duplikatOd])).toEqual([[false, original.id], [true, undefined]]);
  });

  it('refundacija duplikata nosi `duplikatOd` u događaju', async () => {
    const { o, original, duplikat } = await saDuplikatom();
    await o.servis.refundiraj(duplikat.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } });
    expect(dogadjaji(o, 'refundacija.izvrsena').map((d) => [d.razduziZalihe, d.duplikatOd])).toEqual([[false, original.id]]);
  });
});

describe('R3-4 trka: naknadna provera i nov ključ iste prodaje', () => {
  it('nikad dva neoznačena računa', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 25 * MINUT, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.otkazi('k1');
    o.sat.pomeri(16 * MINUT);
    const w = drugaInstanca(o);
    const rezervisi = o.skladiste.rezervisiKljuc.bind(o.skladiste);
    let naknadna: Promise<unknown> | undefined;
    o.skladiste.rezervisiKljuc = async (kljuc, hes, id) => {
      const r = await rezervisi(kljuc, hes, id);
      if (!naknadna && kljuc.endsWith('#0.1')) {
        // Raniji račun je sada potpisan (25. minut), pa ga naknadna provera nalazi usred rezervacije.
        o.sat.pomeri(8 * MINUT);
        naknadna = w.naknadnaProvera();
        await new Promise((res) => setTimeout(res, 20));
      }
      return r;
    };
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    await naknadna;
    expect(naknadna).toBeDefined();
    // Dok k2 nije bio razrešen, raniji račun je čekao; sledeći obilazak ga upisuje.
    o.sat.pomeri(30 * MINUT);
    await o.servis.naknadnaProvera();
    expect(fiskalizovani(o)).toHaveLength(1);
    const izdati = (await o.skladiste.sviZapisi()).filter((z) => z.stanje === 'FISCALIZED');
    expect(izdati.filter((z) => z.duplikatOd === undefined)).toHaveLength(1);
    expect(izdati.map((z) => z.rezultat?.pfrBroj).sort()).toEqual(pfr.svi().sort());
  });

  it('zauzet sledeći redni broj prodaje (upis u toku) drži kasni račun dok se ne razreši', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 25 * MINUT, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    expect((await o.servis.otkazi('k1')).stanje).toBe('OTKAZAN');
    // Drugi proces je rezervisao sledeće mesto prodaje, a zapis još nije upisao.
    const osnova = kljucProdaje('', zahtev(), { vrsta: 'Normal', transakcija: 'Sale' })!;
    await o.skladiste.rezervisiKljuc(`${osnova}#0.1`, osnova, 'u-toku');
    o.sat.pomeri(25 * MINUT);
    await o.servis.naknadnaProvera();
    expect((await o.servis.zapis('k1'))!.stanje).toBe('OTKAZAN');
    expect((await o.skladiste.tok((await o.servis.zapis('k1'))!.id)).map((t) => t.dogadjaj)).toContain('kasni_racun_ceka');
    expect(alarmi(o).filter((a) => a === 'duplikat_kod_pu')).toHaveLength(1);
    // Zapis se nikad nije pojavio (pad posle rezervacije): posle sat vremena račun ide originalu.
    o.sat.pomeri(65 * MINUT);
    await o.servis.naknadnaProvera();
    const k1 = (await o.servis.zapis('k1'))!;
    expect([k1.stanje, k1.rezultat?.pfrBroj]).toEqual(['FISCALIZED', pfr.svi()[0]]);
  });
});

describe('R3-5 posle 401/403 i zamene sertifikata', () => {
  const sve403 = (o: Okruzenje, get: () => number) =>
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return get() === 200 ? json(200, 'null') : json(get(), {});
      return json(200, ODGOVOR_STATUS);
    });

  it('nova referenca: raniji pokušaj se proverava starim sertifikatom, prodaja nije blokirana', async () => {
    const { o, s, novaReferenca } = await saTajnama();
    sve403(o, () => 200);
    expect((await s.izdaj(zahtev())).stanje).toBe('REJECTED');
    novaReferenca();
    o.sat.pomeri(3 * 60_000);
    expect((await s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('REJECTED');
    expect(o.pozivi()).toHaveLength(2);
  });

  it('stari sertifikat više nije čitljiv ili ga PU odbija: blokirano, uz jedan alarm i bez operaterske prečice', async () => {
    for (const nacin of ['prepisan', 'odbijen'] as const) {
      const { o, s, novaReferenca, prepisi } = await saTajnama();
      sve403(o, () => (nacin === 'odbijen' ? 403 : 200));
      await s.izdaj(zahtev());
      if (nacin === 'prepisan') prepisi();
      else novaReferenca();
      o.sat.pomeri(25 * 60 * 60_000);
      // 403 pri GET-u je kao svaki nejasan odgovor: blokada tek kad ni naknadna provera ne uspe.
      if (nacin === 'odbijen') {
        expect(await greska(s.izdaj(zahtev({ kljucIdempotentnosti: 'k2a' })))).toBe('PRODAJA_NA_PROVERI');
        await s.naknadnaProvera();
      }
      for (const k of ['k2', 'k3']) expect(await greska(s.izdaj(zahtev({ kljucIdempotentnosti: k })))).toBe('PRODAJA_BLOKIRANA');
      expect(o.log.zapisi.filter((x) => x.polja?.['alarm'] === 'potrebna_rucna_intervencija')).toHaveLength(1);
      expect(await greska(s.odbaci('k1', { operater: 'ana', razlog: 'nov sertifikat' }))).toBe('NEDOZVOLJENA_RADNJA');
      expect(o.pozivi()).toHaveLength(1);
    }
  });
});

describe('R3-6 prolazno i trajno zauzeće imaju različite kodove', () => {
  it('PRODAJA_NA_PROVERI (ponoviti) i PRODAJA_ZAUZETA (drugi sadržaj)', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return json(500, {});
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    const o2 = await okruzenje();
    lazniVpfr(o2);
    await o2.servis.izdaj(zahtev());
    const s = zahtev().stavke[0]!;
    const iznos = (s.cena * 2) as never;
    const drugi = zahtev({ kljucIdempotentnosti: 'k2', stavke: [s], ocekivaniIznos: iznos, placanja: [{ naziv: 'Kartica (banka)', iznos }] });
    expect(await greska(o2.servis.izdaj(drugi))).toBe('PRODAJA_ZAUZETA');
  });
});

describe('R3-7 posle pune refundacije isti sadržaj pod novim ključem', () => {
  it('traži `ponovnoIzdavanje` ili `deo`; posle toga zakasneo zahtev vraća nov račun', async () => {
    const o = await okruzenje();
    lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    await o.servis.refundiraj(a.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } });
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_ZAUZETA');
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3', ponovnoIzdavanje: true }));
    expect([b.id !== a.id, b.stanje]).toEqual([true, 'FISCALIZED']);
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k4' }))).id).toBe(b.id);
    expect(o.pozivi()).toHaveLength(3);
  });
});
