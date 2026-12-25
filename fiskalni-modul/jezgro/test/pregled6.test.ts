// Regresije iz šestog Opus pregleda (docs/pregledi/2026-12-25-opus-pregled-6.md): repro testovi okrenuti na ispravno
// ponašanje. Odluka koordinatora: nepoznat ishod razrešava samo GET po RequestId-u, nikad operater.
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
    return jeFiskalnaGreska(e) ? e.kod : String(e);
  }
  return 'bez greške';
}
const alarmi = (o: O) => o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => String(x.polja?.['alarm']));
const getovi = (o: O) => o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length;
const tok = async (o: O, kljuc: string) => (await o.skladiste.tok((await o.servis.zapis(kljuc))!.id)).map((t) => t.dogadjaj);
const izdati = async (o: O) => o.skladiste.uStanju(['FISCALIZED']);
const ODLUKA = { operater: 'ana', razlog: 'nema ga kod PU' };

/**
 * Lažni V-PFR: POST se potpisuje (ili ne) i odgovor se gubi (timeout posle slanja); GET po RequestId-u vraća potpisan
 * račun, `null`, ili grešku. `kasni` = potpisano, ali GET to još ne vidi.
 */
function pfr(o: O, p: { potpisi: (n: number) => boolean; timeout: (n: number) => boolean }) {
  const potpisano = new Map<string, Record<string, unknown>>();
  const s = { get: 'ok' as 'ok' | '500' | '403', kasni: false, n: 100 };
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
      if (s.get === '403') return json(403, {});
      const rid = decodeURIComponent(z.url.split('/invoices/')[1]!);
      return json(200, s.kasni ? 'null' : (potpisano.get(rid) ?? 'null'));
    }
    return json(200, ODGOVOR_STATUS);
  });
  return { potpisano, s };
}

/** Potpisan, a GET ga još ne vidi: jedan „ne postoji“, pa odluka operatera (drugi „ne postoji“). */
async function odbacenPaPotpisan() {
  const o = await okruzenje();
  const f = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
  await o.servis.izdaj(zahtev());
  f.s.kasni = true;
  o.sat.pomeri(3 * MIN);
  await o.servis.proveriKodPU('k1');
  o.sat.pomeri(3 * MIN);
  expect((await o.servis.odbaci('k1', ODLUKA)).stanje).toBe('OTKAZAN');
  return { o, ...f };
}

describe('R6-1 nema ručnog prihvatanja broja sa portala', () => {
  it('GET ne radi danima: zapis čeka, jedan alarm, prodaja blokirana; kad proradi, račun ima žurnal i QR', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    expect('prihvati' in o.servis).toBe(false);
    s.get = '500';
    for (let i = 0; i < 4; i++) {
      o.sat.pomeri(9 * SAT);
      await o.servis.proveriKodPU('k1');
    }
    expect(alarmi(o)).toEqual(['potrebna_rucna_intervencija']);
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_BLOKIRANA');
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('RECONCILING'); // isti ključ: isti zapis
    expect(o.pozivi()).toHaveLength(1);
    s.get = 'ok';
    const z = await o.servis.proveriKodPU('k1');
    expect([z.stanje, z.rezultat?.pfrBroj]).toEqual(['FISCALIZED', 'AB12CD34-Dt1Ov2o0-101']);
    expect(z.rezultat?.journal).not.toBe('');
    expect(z.rezultat?.verificationUrl).not.toBe('');
    expect(z.razlozi.map((r) => r.kod)).not.toContain('provera_bez_odgovora');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))).id).toBe(z.id);
  });
});

describe('R6-2 odbacivanje samo uz GET dokaz; nova generacija uvek prvo pita', () => {
  it('nepoznat ishod uz GET 500: ne odbacuje se ni posle 30 dana, i nema drugog slanja', async () => {
    const o = await okruzenje();
    const { potpisano, s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '500';
    for (const pomak of [3 * MIN, 25 * SAT, 30 * DAN]) {
      o.sat.pomeri(pomak);
      expect(await greska(o.servis.odbaci('k1', ODLUKA))).toBe('NEDOZVOLJENA_RADNJA');
    }
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).kljuc).toBe('k1');
    expect(potpisano.size).toBe(1);
  });

  it('jedan „ne postoji“ nije dovoljan bez ranije provere', async () => {
    const o = await okruzenje();
    pfr(o, { potpisi: () => false, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(3 * MIN);
    expect(await greska(o.servis.odbaci('k1', ODLUKA))).toBe('NEDOZVOLJENA_RADNJA');
  });

  it('posle odluke, a potpis se pojavio: GET ga upisuje i nema novog računa', async () => {
    const { o, s, potpisano } = await odbacenPaPotpisan();
    s.kasni = false;
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect([b.kljuc, b.stanje]).toEqual(['k1', 'FISCALIZED']);
    expect(potpisano.size).toBe(1);
    expect(o.pozivi()).toHaveLength(1);
  });

  it('posle odluke i uz „ne postoji“: nov ključ šalje tek posle GET-a', async () => {
    const { o } = await odbacenPaPotpisan();
    const pre = getovi(o);
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('FISCALIZED');
    expect(getovi(o)).toBe(pre + 1);
  });

  it('posle odluke uz GET 500: prodaja ne ide dalje dok provera ne odgovori', async () => {
    const { o, s } = await odbacenPaPotpisan();
    s.get = '500';
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect(o.pozivi()).toHaveLength(1);
  });
});

describe('R6-3 potreban_storno samo kad postoji drugi račun', () => {
  it('kasno nađen račun je jedini: odluka_opovrgnuta_proveriti, bez potreban_storno', async () => {
    const { o, s } = await odbacenPaPotpisan();
    s.kasni = false;
    o.sat.pomeri(DAN + MIN);
    await o.servis.naknadnaProvera();
    const z = (await o.servis.zapis('k1'))!;
    expect(z.stanje).toBe('FISCALIZED');
    expect(await izdati(o)).toHaveLength(1);
    expect(z.razlozi.map((r) => r.kod)).toContain('odluka_opovrgnuta_proveriti');
    expect(z.razlozi.map((r) => r.kod)).not.toContain('potreban_storno');
    expect(alarmi(o)).toEqual(['odluka_opovrgnuta_proveriti']);
  });

  it('prodaja već ima drugi račun: duplikat i potreban_storno', async () => {
    const { o, s } = await odbacenPaPotpisan();
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('FISCALIZED');
    s.kasni = false;
    o.sat.pomeri(16 * MIN);
    await o.servis.naknadnaProvera();
    expect(await izdati(o)).toHaveLength(2);
    expect(alarmi(o)).toEqual(expect.arrayContaining(['duplikat_kod_pu', 'potreban_storno']));
  });
});

describe('R6-4 401/403 na POST: nije potpisano, ali pre nove generacije mirovanje i jedan „ne postoji“', () => {
  it('odmah: bez GET-a i bez slanja; posle mirovanja jedan GET pa POST', async () => {
    const o = await okruzenje();
    let n = 0;
    o.http.uvek((z) => {
      if (z.metod === 'POST') return ++n === 1 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('REJECTED');
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect([getovi(o), o.pozivi().length]).toEqual([0, 1]);
    o.sat.pomeri(3 * MIN);
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('FISCALIZED');
    expect([getovi(o), o.pozivi().length]).toEqual([1, 2]);
  });
});

describe('R6-5 jedan 401/403 na GET nije blokada', () => {
  it('prolazno zauzeće bez alarma, a sledeći pokušaj prolazi', async () => {
    const o = await okruzenje();
    const s = { post403: true, get: 200 };
    o.http.uvek((z) => {
      if (z.metod === 'POST') return s.post403 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
      if (z.url.includes('/invoices/')) return json(s.get, s.get === 200 ? 'null' : {});
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(20 * MIN);
    await o.servis.naknadnaProvera();
    o.sat.pomeri(25 * SAT);
    s.post403 = false;
    s.get = 403;
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect(alarmi(o)).toEqual([]);
    s.get = 200;
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))).stanje).toBe('FISCALIZED');
  });

  it('GET 403 posle nepoznatog ishoda: bez blokade i alarma pre praga', async () => {
    const o = await okruzenje();
    const { s } = pfr(o, { potpisi: () => true, timeout: (n) => n === 101 });
    await o.servis.izdaj(zahtev());
    s.get = '403';
    o.sat.pomeri(3 * MIN);
    await o.servis.proveriKodPU('k1');
    expect(alarmi(o)).toEqual([]);
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).kljuc).toBe('k1');
  });
});

describe('R6-7 zatvaranje naknadne provere', () => {
  it('bez mogućeg potpisa: zatvara se posle 3 jasna „ne postoji“ u rasponu od bar 24 h', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(16 * MIN);
    await o.servis.naknadnaProvera(); // 1
    o.sat.pomeri(DAN);
    await o.servis.naknadnaProvera(); // 2
    expect(await tok(o, 'k1')).not.toContain('naknadna_zatvorena');
    o.sat.pomeri(DAN);
    await o.servis.naknadnaProvera(); // 3
    expect(await tok(o, 'k1')).toContain('naknadna_zatvorena');
    const pre = getovi(o);
    for (let d = 0; d < 5; d++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    expect(getovi(o)).toBe(pre);
  });

  it('obe faze u istom obilasku su jedan odgovor', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => (z.metod === 'POST' ? json(403, {}) : z.url.includes('/invoices/') ? json(200, 'null') : json(200, ODGOVOR_STATUS)));
    await o.servis.izdaj(zahtev());
    for (let d = 0; d < 2; d++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    expect(await tok(o, 'k1')).not.toContain('naknadna_zatvorena');
    o.sat.pomeri(DAN + MIN);
    await o.servis.naknadnaProvera();
    expect(await tok(o, 'k1')).toContain('naknadna_zatvorena');
  });

  it('sa mogućim potpisom ostaje otvorena (dnevno) i nalazi potpis i posle 10 dana', async () => {
    const { o, s } = await odbacenPaPotpisan();
    for (let d = 0; d < 10; d++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    expect(await tok(o, 'k1')).not.toContain('naknadna_zatvorena');
    expect(trebaNaknadnuProveru((await o.servis.zapis('k1'))!)).toBe(true);
    const pre = getovi(o);
    o.sat.pomeri(SAT);
    await o.servis.naknadnaProvera(); // ne češće od jednom dnevno
    expect(getovi(o)).toBe(pre);
    s.kasni = false;
    o.sat.pomeri(DAN);
    await o.servis.naknadnaProvera();
    expect((await o.servis.zapis('k1'))!.stanje).toBe('FISCALIZED');
  });
});
