// Repro za pregled eb55729..6adb6ea (Opus pregled 5). Testovi PROLAZE kad potvrđuju opisano ponašanje.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { HttpGreska, type HttpZahtev } from '../src/portovi/http.js';
import { FiscalService } from '../src/servis/fiscal-service.js';
import { json } from '../src/testing.js';
import { emostMesto, pravilo, SVE_OSTALO } from './fiksture.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { zahtev } from './fiksture/racun.js';
import { okruzenje } from './fiksture/servis.js';

const MIN = 60_000;
const SAT = 60 * MIN;
type O = Awaited<ReturnType<typeof okruzenje>>;

async function greska(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return jeFiskalnaGreska(e) ? `${e.kod}: ${e.message}` : String(e);
  }
  return 'bez greške';
}
const alarmi = (o: O) => o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => String(x.polja?.['alarm']));

/** Lažni V-PFR sa pamćenjem po RequestId-u: šta je potpisano, GET vraća isto. */
function pfrSaPamcenjem(o: O, p: { posaljiTimeout?: (n: number) => boolean; getNe?: (rid: string, z: HttpZahtev) => boolean; requestedBy?: (z: HttpZahtev) => string } = {}) {
  const potpisano = new Map<string, Record<string, unknown>>();
  let n = 100;
  o.http.uvek((z) => {
    if (z.metod === 'POST' && z.url.endsWith('/api/v3/invoices')) {
      const rid = z.zaglavlja['RequestId']!;
      n++;
      const telo = JSON.parse(z.telo ?? '{}') as { items?: { totalAmount: number }[] };
      const ukupno = Math.round((telo.items ?? []).reduce((s, i) => s + i.totalAmount * 100, 0)) / 100;
      const rb = p.requestedBy?.(z) ?? 'AB12CD34';
      const inv = odgovorIzdat({ requestedBy: rb, signedBy: 'Dt1Ov2o0', invoiceNumber: `${rb}-Dt1Ov2o0-${n}`, totalCounter: n, totalAmount: ukupno, sdcDateTime: o.sat.sad().toISOString() });
      potpisano.set(rid, inv);
      // PFR je potpisao, a klijent nije dobio odgovor (E-08: prekid posle 1,5 s → potpisan).
      if (p.posaljiTimeout?.(n)) return new HttpGreska('posle_slanja', 'timeout', 'timeout posle slanja');
      return json(200, inv);
    }
    if (z.url.includes('/api/v3/invoices/')) {
      const rid = decodeURIComponent(z.url.split('/api/v3/invoices/')[1]!);
      if (p.getNe?.(rid, z)) return json(500, {});
      const inv = potpisano.get(rid);
      return json(200, inv ?? 'null');
    }
    return json(200, ODGOVOR_STATUS);
  });
  return { potpisano };
}

describe('R5-1 odbaci posle 24 h za RECONCILING (ishod nepoznat) → drugi račun za istu prodaju', () => {
  it('prvi pokušaj potpisan (timeout), GET po njemu 24 h vraća 500; operater odbacuje; nova prodaja dobija drugi račun', async () => {
    const o = await okruzenje();
    let ridA = '';
    const { potpisano } = pfrSaPamcenjem(o, {
      posaljiTimeout: (n) => n === 101,
      getNe: (rid) => rid === ridA && !getRadi,
    });
    let getRadi = false;
    const a = await o.servis.izdaj(zahtev());
    ridA = a.requestId;
    expect(a.stanje).toBe('RECONCILING');
    // Worker proverava svakih nekoliko minuta tokom 25 h: GET po RequestId-u ne daje odgovor (500).
    for (let i = 0; i < 50; i++) {
      o.sat.pomeri(30 * MIN);
      await o.servis.proveriKodPU('k1');
    }
    expect((await o.servis.zapis('k1'))!.stanje).toBe('RECONCILING');
    // Pre izmene (eb55729) ovo je bilo odbijeno uvek (nejasno). Sada je dozvoljeno posle 24 h.
    const odl = await o.servis.odbaci('k1', { operater: 'ana', razlog: 'PFR ne odgovara 24 h' });
    expect([odl.stanje, odl.odluka?.vrsta]).toEqual(['OTKAZAN', 'odbaceno']);
    // Ista prodaja pod novim ključem: šalje se i potpisuje.
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect(b.stanje).toBe('FISCALIZED');
    // Kod PU sada postoje DVA računa za istu prodaju.
    expect(potpisano.size).toBe(2);
    // Otkrivanje je samo naknadno i samo ako GET proradi u roku od 7 dana od poslednje izmene zapisa.
    getRadi = true;
    o.sat.pomeri(20 * MIN);
    await o.servis.naknadnaProvera();
    console.log('R5-1 alarmi', alarmi(o));
    expect(alarmi(o)).toContain('duplikat_kod_pu');
  });

  it('dovoljna je jedna prolazna greška GET-a u trenutku odluke (ne 24 h bez odgovora)', async () => {
    const o = await okruzenje();
    let ridA = '';
    let pokvaren = false;
    pfrSaPamcenjem(o, { posaljiTimeout: (n) => n === 101, getNe: (rid) => rid === ridA && pokvaren });
    const a = await o.servis.izdaj(zahtev());
    ridA = a.requestId;
    // Prva provera GET radi, ali zapis ostaje RECONCILING (npr. ograničenje); ovde: provera se ne pokreće 25 h.
    o.sat.pomeri(25 * SAT);
    pokvaren = true; // jedan 500 tačno kad operater odlučuje
    const odl = await greska(o.servis.odbaci('k1', { operater: 'ana', razlog: 'x' }));
    console.log('R5-1b', odl, (await o.servis.zapis('k1'))!.stanje);
    expect((await o.servis.zapis('k1'))!.stanje).toBe('OTKAZAN');
  });
});

describe('R5-3 PRODAJA_BLOKIRANA za prolaznu grešku kod zapisa čija je naknadna provera već završena', () => {
  it('posle 24 h jedan 503 → trajan kod i alarm; posle oporavka odbaci je odbijen, a ponavljanje bi prošlo', async () => {
    const o = await okruzenje();
    const s = { post403: true, get503: false };
    o.http.uvek((z) => {
      if (z.metod === 'POST') return s.post403 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
      if (z.url.includes('/invoices/')) return s.get503 ? json(503, {}) : json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('REJECTED');
    // Naknadne provere (15 min i 24 h) uspešne: "ne postoji".
    o.sat.pomeri(20 * MIN);
    await o.servis.naknadnaProvera();
    o.sat.pomeri(25 * SAT);
    await o.servis.naknadnaProvera();
    const tok = (await o.skladiste.tok((await o.servis.zapis('k1'))!.id)).map((t) => t.dogadjaj);
    expect(tok).toContain('naknadna_24h');
    // Dan kasnije: sertifikat ispravljen, nova prodaja; PFR baš tada vrati jedan 503.
    s.post403 = false;
    s.get503 = true;
    const kod = await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })));
    s.get503 = false;
    const odbaci = await greska(o.servis.odbaci('k1', { operater: 'ana', razlog: 'x' }));
    const ponovo = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    console.log('R5-3', { kod, odbaci, alarmi: alarmi(o), ponovo: ponovo.stanje });
    expect(kod.startsWith('PRODAJA_BLOKIRANA')).toBe(true);
    expect(alarmi(o)).toContain('prodaja_blokirana');
    expect(odbaci.startsWith('NEDOZVOLJENA_RADNJA')).toBe(true);
    expect(ponovo.stanje).toBe('FISCALIZED');
  });
});

describe('R5-4 niz totalCounter se grupiše po signedBy (V-PFR) umesto po requestedBy (naš BE)', () => {
  it('dva prodajna mesta sa različitim sertifikatima, isti V-PFR: lažna rupa', async () => {
    const M1 = emostMesto({ id: 'k1', jid: 'AAAA1111', sertifikatRef: 'sert/k1', vpfrUrl: 'https://vpfr-1.test.invalid' });
    const M2 = emostMesto({ id: 'k2', jid: 'BBBB2222', sertifikatRef: 'sert/k2', vpfrUrl: 'https://vpfr-2.test.invalid' });
    const o = await okruzenje({
      mesta: [M1, M2],
      pravila: [pravilo({ redniBroj: 1, cilj: 'k1', prodavnica: 'p1' }), pravilo({ redniBroj: 2, cilj: 'k2', prodavnica: 'p2' }), SVE_OSTALO],
    });
    // Brojač je po našem BE (E-03: prvi račun novog sertifikata je …-1); signedBy je UID V-PFR-a, isti za oba.
    const brojaci: Record<string, number> = { AAAA1111: 500, BBBB2222: 1 };
    o.http.uvek((z) => {
      if (z.metod !== 'POST') return json(200, ODGOVOR_STATUS);
      const rb = z.url.includes('vpfr-1') ? 'AAAA1111' : 'BBBB2222';
      const t = brojaci[rb]!++;
      return json(200, odgovorIzdat({ requestedBy: rb, signedBy: 'Dt1Ov2o0', invoiceNumber: `${rb}-Dt1Ov2o0-${t}`, totalCounter: t, sdcDateTime: o.sat.sad().toISOString() }));
    });
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'a1', porudzbina: 'P-1', prodavnica: 'p1' }));
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'b1', porudzbina: 'P-2', prodavnica: 'p2' }));
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'a2', porudzbina: 'P-3', prodavnica: 'p1' }));
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'b2', porudzbina: 'P-4', prodavnica: 'p2' }));
    const svi = (await o.skladiste.uStanju(['FISCALIZED'])).map((z) => z.rezultat?.pfrBroj);
    o.sat.pomeri(25 * SAT);
    const rupe = await o.servis.proveriBrojac();
    const zapis = o.log.zapisi.filter((x) => x.polja?.['alarm'] === 'rupa_u_brojacu').map((x) => x.polja);
    console.log('R5-4', { svi, rupe, zapis });
    expect(rupe).toBe(1);
  });
});

describe('R5-5 BRAVA_IZGUBLJENA ne poništava ono što je urađeno pod izgubljenom bravom', () => {
  it('zapis napravljen pod bravom ostaje; isti ključ ga šalje bez nove provere prodaje', async () => {
    const o = await okruzenje();
    let n = 0;
    o.http.uvek((z) => {
      if (z.metod !== 'POST') return json(200, z.url.includes('/invoices/') ? 'null' : ODGOVOR_STATUS);
      n++;
      return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${n}` }));
    });
    let izgubi = true;
    const sk = o.skladiste as unknown as { zakljucano?: <T>(p: string, f: () => Promise<T>) => Promise<T> };
    sk.zakljucano = async <T>(_p: string, f: () => Promise<T>): Promise<T> => {
      const r = await f();
      if (izgubi) {
        izgubi = false;
        const { FiskalnaGreska } = await import('../src/domen/greske.js');
        throw new FiskalnaGreska('BRAVA_IZGUBLJENA', 'veza pukla');
      }
      return r;
    };
    const s = new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost' });
    const prvi = await greska(s.izdaj(zahtev()));
    const z = await s.zapis('k1');
    const drugi = await s.izdaj(zahtev());
    console.log('R5-5', { prvi, zapisPosleGreske: z?.stanje, drugi: drugi.stanje, slanja: n });
    expect(prvi.startsWith('BRAVA_IZGUBLJENA')).toBe(true);
    expect(z?.stanje).toBe('RECEIVED');
    expect(drugi.stanje).toBe('FISCALIZED');
  });
});

describe('R5-3b spor PFR (rok pod bravom) posle 24 h = trajna blokada', () => {
  it('GET koji kasni duže od rokProvereMs → PRODAJA_BLOKIRANA i alarm, iako PFR radi', async () => {
    const o = await okruzenje();
    let spor = false;
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return spor ? new Promise((r) => setTimeout(() => r(json(200, 'null')), 300)) : json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(25 * SAT);
    spor = true;
    const s = new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', rokProvereMs: 100 });
    const kod = await greska(s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })));
    const razlozi = (await o.servis.zapis('k1'))!.razlozi;
    console.log('R5-3b', { kod, alarmi: alarmi(o), razlozi });
    expect(kod.startsWith('PRODAJA_BLOKIRANA')).toBe(true);
    expect(razlozi.map((r) => r.detalj).join(' ')).toMatch(/rok za proveru pod bravom je istekao/);
  });
});

describe('R5-1c (postojeće od ranije) RECONCILING + GET 401/403 → reject odmah posle mirovanja', () => {
  it('potpisan prvi pokušaj, GET 403 → odbaci prolazi bez 24 h → drugi račun', async () => {
    const o = await okruzenje();
    let ridA = '';
    const { potpisano } = pfrSaPamcenjem(o, { posaljiTimeout: (n) => n === 101 });
    const orig = (o.http as unknown as { odgovori?: unknown }).odgovori;
    void orig;
    const a = await o.servis.izdaj(zahtev());
    ridA = a.requestId;
    o.http.uvek((z) => {
      if (z.url.includes('/api/v3/invoices/') && z.url.includes(encodeURIComponent(ridA))) return json(403, {});
      if (z.metod === 'POST') {
        potpisano.set(z.zaglavlja['RequestId']!, {});
        return json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-202', totalCounter: 202, sdcDateTime: o.sat.sad().toISOString() }));
      }
      return json(200, ODGOVOR_STATUS);
    });
    o.sat.pomeri(5 * MIN);
    const odl = await greska(o.servis.odbaci('k1', { operater: 'ana', razlog: '403' }));
    const st = (await o.servis.zapis('k1'))!.stanje;
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    console.log('R5-1c', { odl, st, b: b.stanje, potpisano: potpisano.size });
    expect(st).toBe('OTKAZAN');
    expect(b.stanje).toBe('FISCALIZED');
    expect(potpisano.size).toBe(2);
  });
});
