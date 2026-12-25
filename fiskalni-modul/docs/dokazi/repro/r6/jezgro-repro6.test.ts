// Repro za pregled d2835c8..2571056 (Opus pregled 6). Testovi PROLAZE kad potvrđuju opisano ponašanje (nalaz).
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { HttpGreska, type HttpZahtev } from '../src/portovi/http.js';
import { trebaNaknadnuProveru } from '../src/servis/ponavljanje.js';
import { json } from '../src/testing.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { zahtev } from './fiksture/racun.js';
import { okruzenje } from './fiksture/servis.js';

const MIN = 60_000;
const SAT = 60 * MIN;
const DAN = 24 * SAT;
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

/**
 * Lažni V-PFR: POST se potpisuje (ili ne) i odgovor se gubi (timeout posle slanja); GET po RequestId-u vraća
 * potpisan račun, `null`, ili grešku.
 */
function pfr(o: O, p: { potpisi: (n: number) => boolean; timeout: (n: number) => boolean }) {
  const potpisano = new Map<string, Record<string, unknown>>();
  const s = { get: 'ok' as 'ok' | '500', n: 100 };
  o.http.uvek((z: HttpZahtev) => {
    if (z.metod === 'POST') {
      s.n++;
      const telo = JSON.parse(z.telo ?? '{}') as { items?: { totalAmount: number }[] };
      const ukupno = Math.round((telo.items ?? []).reduce((a, i) => a + i.totalAmount * 100, 0)) / 100;
      const inv = odgovorIzdat({ signedBy: 'Dt1Ov2o0', invoiceNumber: `AB12CD34-Dt1Ov2o0-${s.n}`, totalCounter: s.n, totalAmount: ukupno, sdcDateTime: o.sat.sad().toISOString() });
      if (p.potpisi(s.n)) potpisano.set(z.zaglavlja['RequestId']!, inv);
      if (p.timeout(s.n)) return new HttpGreska('posle_slanja', 'timeout', 'timeout');
      return json(200, inv);
    }
    if (z.url.includes('/invoices/')) {
      if (s.get === '500') return json(500, {});
      const rid = decodeURIComponent(z.url.split('/invoices/')[1]!);
      return json(200, potpisano.get(rid) ?? 'null');
    }
    return json(200, ODGOVOR_STATUS);
  });
  return { potpisano, s };
}

describe('R6-1 accept sa portala PU: broj koji PFR ne potvrđuje', () => {
  it('(a) PFR jasno kaže „nema računa“ za naš RequestId, a operater ipak veže izmišljen broj od pre 23 h → FISCALIZED', async () => {
    const o = await okruzenje();
    // Prvi POST nije potpisan (odgovor izgubljen): GET po njemu je `null` (NE_POSTOJI), PFR radi ispravno.
    pfr(o, { potpisi: () => false, timeout: (n) => n === 101 });
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('RECONCILING');
    o.sat.pomeri(5 * MIN);
    const z0 = (await o.servis.zapis('k1'))!;
    const vreme = new Date(z0.kreiran.getTime() - 23 * SAT); // dan pre prijema zahteva
    const z = await o.servis.prihvati('k1', { operater: 'ana', razlog: 'portal', pfrBroj: 'AB12CD34-Dt1Ov2o0-999', saPortala: { vreme } });
    const dog = o.outbox.dogadjaji.map((d) => d.vrsta);
    console.log('R6-1a', { stanje: z.stanje, broj: z.rezultat?.pfrBroj, vreme: z.rezultat?.sdcDateTime, journal: JSON.stringify(z.rezultat?.journal), dog, razlozi: z.razlozi.map((r) => r.kod) });
    expect(z.stanje).toBe('FISCALIZED');
    expect(z.rezultat?.journal).toBe('');
    expect(dog).toContain('racun.fiskalizovan');
    // Prodaja je „izdata“: nov ključ ne šalje ništa, a račun kod PU ne postoji.
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).kljuc).toBe('k1');
    expect(o.pozivi()).toHaveLength(1);
  });

  it('(b) jedan pokušaj: posle accept-a sa portala nema naknadne provere, pa pogrešan broj ostaje zauvek (bez alarma)', async () => {
    const o = await okruzenje();
    // Prvi POST JE potpisan (stvarni broj …-101), odgovor izgubljen; GET ne radi u trenutku odluke.
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(5 * MIN);
    // Operater na portalu bira pogrešan račun istog iznosa (npr. druge prodaje koja je takođe u nepoznatom ishodu).
    const z = await o.servis.prihvati('k1', { operater: 'ana', razlog: 'portal', pfrBroj: 'AB12CD34-Dt1Ov2o0-555', saPortala: { vreme: o.sat.sad() } });
    expect(z.stanje).toBe('FISCALIZED');
    expect(trebaNaknadnuProveru(z)).toBe(false);
    // GET proradi; worker radi danima.
    s.get = 'ok';
    for (let d = 0; d < 3; d++) {
      o.sat.pomeri(DAN);
      await o.servis.oporavi();
      await o.servis.obradiNaCekanju();
      await o.servis.naknadnaProvera();
    }
    const kraj = (await o.servis.zapis('k1'))!;
    const sviBrojevi = (await o.skladiste.uStanju(['FISCALIZED'])).map((x) => x.rezultat?.pfrBroj);
    console.log('R6-1b', { broj: kraj.rezultat?.pfrBroj, sviBrojevi, alarmi: alarmi(o) });
    expect(kraj.rezultat?.pfrBroj).toBe('AB12CD34-Dt1Ov2o0-555');
    expect(sviBrojevi).not.toContain('AB12CD34-Dt1Ov2o0-101'); // stvarni račun prodaje nikad nije upisan
    expect(alarmi(o)).not.toContain('duplikat_kod_pu');
  });

  it('(c) otkazan posle dva „ne postoji“ i izdat pod novim ključem: accept sa portala pravi „duplikat“ od izmišljenog broja', async () => {
    const o = await okruzenje();
    pfr(o, { potpisi: (n) => n !== 101, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(3 * MIN);
    await o.servis.proveriKodPU('k1'); // ne postoji (1)
    o.sat.pomeri(3 * MIN);
    await o.servis.proveriKodPU('k1'); // ne postoji (2) → NOT_FISCALIZED
    o.sat.pomeri(3 * MIN);
    expect((await o.servis.otkazi('k1')).stanje).toBe('OTKAZAN');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('FISCALIZED');
    o.sat.pomeri(MIN);
    const r = await greska(o.servis.prihvati('k1', { operater: 'ana', razlog: 'portal', pfrBroj: 'AB12CD34-Dt1Ov2o0-777', saPortala: { vreme: o.sat.sad() } }));
    const dupl = (await o.skladiste.uStanju(['FISCALIZED'])).filter((x) => x.duplikatOd !== undefined).map((x) => [x.rezultat?.pfrBroj, x.razlozi.map((y) => y.kod)]);
    console.log('R6-1c', { r, dupl, alarmi: alarmi(o) });
    expect(r).toBe('bez greške');
    expect(dupl).toEqual([['AB12CD34-Dt1Ov2o0-777', ['duplikat_kod_pu']]]);
    expect(alarmi(o)).toContain('duplikat_kod_pu');
  });
});

describe('R6-2 reject uz potvrdu „ne postoji“ nema vremenski prag', () => {
  it('5 min posle izgubljenog odgovora (GET 500): potvrda prolazi odmah, nov ključ izdaje drugi račun', async () => {
    const o = await okruzenje();
    const { potpisano, s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(3 * MIN);
    const z = await o.servis.odbaci('k1', { operater: 'ana', razlog: 'nema na portalu', potvrdaNePostoji: { dokaz: 'portal PU 13:35: nema' } });
    expect(z.stanje).toBe('OTKAZAN');
    s.get = 'ok'; // PFR ponovo odgovara: GET bi sada našao prvi račun
    const g0 = o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length;
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    const getovaPreNovog = o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length - g0;
    console.log('R6-2', { b: b.stanje, potpisano: potpisano.size, getovaPreNovog });
    expect(getovaPreNovog).toBe(0);
    expect(b.stanje).toBe('FISCALIZED');
    expect(potpisano.size).toBe(2);
  });
});

describe('R6-3 potreban_storno i kad je kasno nađen račun JEDINI račun prodaje', () => {
  it('potvrda „ne postoji“, prodaja nije ponovljena; nalaz posle dan → razlog i alarm potreban_storno', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(25 * SAT);
    await o.servis.odbaci('k1', { operater: 'ana', razlog: 'nema', potvrdaNePostoji: { dokaz: 'portal PU: nema računa' } });
    s.get = 'ok';
    o.sat.pomeri(DAN + MIN);
    await o.servis.naknadnaProvera();
    const z = (await o.servis.zapis('k1'))!;
    const svi = (await o.skladiste.uStanju(['FISCALIZED'])).length;
    console.log('R6-3', { stanje: z.stanje, razlozi: z.razlozi.map((r) => r.kod), alarmi: alarmi(o), izdatih: svi, dog: o.outbox.dogadjaji.map((d) => d.vrsta) });
    expect(z.stanje).toBe('FISCALIZED');
    expect(svi).toBe(1); // nema drugog računa
    expect(z.razlozi.map((r) => r.kod)).toContain('potreban_storno');
    expect(alarmi(o)).toContain('potreban_storno');
  });
});

describe('R6-4 (postojeće) 401/403 na POST: nov ključ šalje posle jednog „ne postoji“, bez mirovanja', () => {
  it('REJECTED (403, proveriPreNovog) → odmah k2: jedan GET i POST u istoj sekundi', async () => {
    const o = await okruzenje();
    let n = 0;
    o.http.uvek((z) => {
      if (z.metod === 'POST') {
        n++;
        return n === 1 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
      }
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('REJECTED');
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    // Takođe: odbaci uz dokaz na REJECTED ne traži mirovanje.
    console.log('R6-4', { b: b.stanje, posta: o.pozivi().length });
    expect(b.stanje).toBe('FISCALIZED');
    expect(o.pozivi()).toHaveLength(2);
  });
});

describe('R6-5 jedan prolazni 401/403 na GET odmah blokira prodaju (kao pre ispravke nalaza 3 za 503)', () => {
  it('REJECTED (403), 15 min provera prošla; 1 h kasnije jedan GET 403 → PRODAJA_BLOKIRANA, a sledeći pokušaj prolazi', async () => {
    const o = await okruzenje();
    const s = { post403: true, get: 200 };
    o.http.uvek((z) => {
      if (z.metod === 'POST') return s.post403 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
      if (z.url.includes('/invoices/')) return json(s.get, s.get === 200 ? 'null' : {});
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(20 * MIN);
    await o.servis.naknadnaProvera(); // naknadna_15m: jasno „ne postoji“
    o.sat.pomeri(SAT);
    s.post403 = false;
    s.get = 403; // jedan prolazni 403 (npr. WAF / provera opoziva)
    const prvi = await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })));
    s.get = 200;
    const drugi = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }));
    console.log('R6-5', { prvi, alarmi: alarmi(o), drugi: drugi.stanje });
    expect(prvi.startsWith('PRODAJA_BLOKIRANA')).toBe(true);
    expect(alarmi(o)).toContain('prodaja_blokirana');
    expect(drugi.stanje).toBe('FISCALIZED');
  });
});

describe('R6-6 kaskada: pogrešan broj sa portala (račun druge prodaje) → TUDJI kod druge → reject bez dokaza → drugi račun', () => {
  it('A i B istog iznosa, oba potpisana a odgovori izgubljeni; A prihvata B-ov broj', async () => {
    const o = await okruzenje();
    const { potpisano, s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 || n === 102 });
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'kA', porudzbina: 'P-A' })); // → …-101 (A)
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'kB', porudzbina: 'P-B' })); // → …-102 (B)
    s.get = '500';
    o.sat.pomeri(5 * MIN);
    // Na portalu dva računa istog iznosa u istom minutu; operater za A bira …-102.
    await o.servis.prihvati('kA', { operater: 'ana', razlog: 'portal', pfrBroj: 'AB12CD34-Dt1Ov2o0-102', saPortala: { vreme: o.sat.sad() } });
    s.get = 'ok';
    o.sat.pomeri(5 * MIN);
    const b = await o.servis.proveriKodPU('kB');
    const prihvatiB = await greska(o.servis.prihvati('kB', { operater: 'ana', razlog: 'to je B', pfrBroj: 'AB12CD34-Dt1Ov2o0-102', saPortala: { vreme: o.sat.sad() } }));
    const odbaciB = await o.servis.odbaci('kB', { operater: 'ana', razlog: 'tuđ račun' }); // TUDJI: dokaz se ne traži
    const b2 = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'kB2', porudzbina: 'P-B' }));
    for (let d = 0; d < 3; d++) {
      o.sat.pomeri(DAN);
      await o.servis.naknadnaProvera();
    }
    const izdati = (await o.skladiste.uStanju(['FISCALIZED'])).map((x) => `${x.porudzbina}:${x.rezultat?.pfrBroj}`);
    console.log('R6-6', { b: [b.stanje, b.razlozi.map((r) => r.kod)], prihvatiB, odbaciB: odbaciB.stanje, b2: b2.stanje, izdati, potpisano: potpisano.size, alarmi: alarmi(o) });
    expect(b.razlozi.map((r) => r.kod)).toContain('tudji_racun');
    expect(odbaciB.stanje).toBe('OTKAZAN');
    expect(b2.stanje).toBe('FISCALIZED');
    expect(potpisano.size).toBe(3); // PU: …-101 (A, nigde upisan), …-102 (B, upisan na A), …-103 (B ponovo)
    expect(izdati).toEqual(['P-A:AB12CD34-Dt1Ov2o0-102', 'P-B:AB12CD34-Dt1Ov2o0-103']);
  });
});

describe('R6-7 naknadna provera posle potvrde „ne postoji“', () => {
  it('(a) drugi račun iz R6-2 se kasnije otkriva: duplikat + potreban_storno (provera nije zaustavljena)', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(3 * MIN);
    await o.servis.odbaci('k1', { operater: 'ana', razlog: 'nema', potvrdaNePostoji: { dokaz: 'portal PU: nema računa' } });
    s.get = 'ok';
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    o.sat.pomeri(16 * MIN);
    await o.servis.naknadnaProvera();
    const izdati = (await o.skladiste.uStanju(['FISCALIZED'])).map((x) => [x.rezultat?.pfrBroj, x.duplikatOd !== undefined, x.razlozi.map((r) => r.kod)]);
    console.log('R6-7a', { izdati, alarmi: alarmi(o) });
    expect(izdati).toHaveLength(2);
    expect(alarmi(o)).toEqual(expect.arrayContaining(['duplikat_kod_pu', 'potreban_storno']));
  });

  it('(b) jasno „ne postoji“ 10 dana zaredom: provera se nikad ne zatvara (GET dnevno zauvek, bez naknadna_24h)', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => false, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(3 * MIN);
    await o.servis.odbaci('k1', { operater: 'ana', razlog: 'nema', potvrdaNePostoji: { dokaz: 'portal PU: nema računa' } });
    s.get = 'ok';
    const getPre = o.http.zahtevi.filter((z) => z.url.includes('/invoices/')).length;
    for (let d = 0; d < 10; d++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    const z = (await o.servis.zapis('k1'))!;
    const tok = (await o.skladiste.tok(z.id)).map((t) => t.dogadjaj);
    const getPosle = o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length - getPre;
    console.log('R6-7b', { stanje: z.stanje, getPosle, ima24h: tok.includes('naknadna_24h'), dnevna: tok.filter((t) => t === 'naknadna_dnevna').length, i: trebaNaknadnuProveru(z) });
    expect(tok).not.toContain('naknadna_24h');
    expect(getPosle).toBeGreaterThanOrEqual(9);
  });

  it('(c) posle kasnog nalaza (jedini račun, FISCALIZED): dnevne provere se nastavljaju; da li se alarm ponavlja?', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(25 * SAT);
    await o.servis.odbaci('k1', { operater: 'ana', razlog: 'nema', potvrdaNePostoji: { dokaz: 'portal PU: nema računa' } });
    s.get = 'ok';
    o.sat.pomeri(DAN + MIN);
    await o.servis.naknadnaProvera();
    const a0 = alarmi(o).length;
    const getPre = o.http.zahtevi.filter((z) => z.url.includes('/invoices/')).length;
    for (let d = 0; d < 5; d++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    const getPosle = o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length - getPre;
    const z = (await o.servis.zapis('k1'))!;
    console.log('R6-7c', { stanje: z.stanje, a0, alarmiPosle: alarmi(o).slice(a0), getPosle, izdatih: (await o.skladiste.uStanju(['FISCALIZED'])).length });
    expect(z.stanje).toBe('FISCALIZED');
  });
});

describe('R6-8 da li dnevna provera brojača otkriva pogrešan broj sa portala', () => {
  it('k0 normalno (101), k1 potpisan kao 102 a operater upiše 555, k2 normalno (103) → rupa_u_brojacu?', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 102 });
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k0', porudzbina: 'P-0' }));
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k1', porudzbina: 'P-1' }));
    s.get = '500';
    o.sat.pomeri(5 * MIN);
    await o.servis.prihvati('k1', { operater: 'ana', razlog: 'portal', pfrBroj: 'AB12CD34-Dt1Ov2o0-555', saPortala: { vreme: o.sat.sad() } });
    s.get = 'ok';
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2', porudzbina: 'P-2' }));
    o.sat.pomeri(25 * SAT);
    const rupe = await o.servis.proveriBrojac();
    const rupaLog = o.log.zapisi.filter((x) => x.polja?.['alarm'] === 'rupa_u_brojacu').map((x) => `${x.polja?.['potpisnik']}:${x.polja?.['opseg']}`);
    console.log('R6-8', { rupe, rupaLog });
  });
});
