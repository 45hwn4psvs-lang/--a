// Regresije iz petog Opus pregleda (docs/pregledi/2026-12-25-opus-pregled-5.md): repro testovi okrenuti na ispravno ponašanje.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseDinari } from '../src/domen/novac.js';
import { VrstaPlacanja } from '../src/domen/tipovi.js';
import { HttpGreska, type HttpZahtev } from '../src/portovi/http.js';
import { FiscalService, type OpcijeServisa } from '../src/servis/fiscal-service.js';
import { json } from '../src/testing.js';
import { emostMesto, pravilo, SVE_OSTALO } from './fiksture.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { TABELE, zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje, pfrPotpisuje } from './fiksture/servis.js';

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
const dogadjaji = async (o: O, kljuc: string) => o.skladiste.tok((await o.servis.zapis(kljuc))!.id);
const instanca = (o: O, p: Partial<OpcijeServisa> = {}): FiscalService =>
  new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', ...p });
const POTVRDA = { operater: 'ana', razlog: 'provereno na portalu', potvrdaNePostoji: { dokaz: 'Portal PU, pretraga 12.12. u 15h: nema računa' } };
const BEZ = { operater: 'ana', razlog: 'PFR ne odgovara' };

/** Lažni V-PFR sa pamćenjem po RequestId-u; `get` kvari proveru, `timeout` = potpisan, a odgovor izgubljen. */
function pfr(o: O) {
  const potpisano = new Map<string, Record<string, unknown>>();
  const s = { get: 'ok' as 'ok' | '500' | '403' | 'nema', timeout: true, n: 100 };
  o.http.uvek((z: HttpZahtev) => {
    if (z.metod === 'POST') {
      s.n++;
      const inv = odgovorIzdat({ invoiceNumber: `AB12CD34-Dt1Ov2o0-${s.n}`, totalCounter: s.n, sdcDateTime: o.sat.sad().toISOString() });
      potpisano.set(z.zaglavlja['RequestId']!, inv);
      if (s.timeout) {
        s.timeout = false;
        return new HttpGreska('posle_slanja', 'timeout', 'timeout');
      }
      return json(200, inv);
    }
    if (z.url.includes('/invoices/')) {
      if (s.get === '500') return json(500, {});
      if (s.get === '403') return json(403, {});
      const rid = decodeURIComponent(z.url.split('/invoices/')[1]!);
      return json(200, s.get === 'nema' ? 'null' : (potpisano.get(rid) ?? 'null'));
    }
    return json(200, ODGOVOR_STATUS);
  });
  return { potpisano, s };
}

/** POST vraća 403 (PFR je odgovorio, ali je potpis moguć). */
function odbija(o: O) {
  const s = { post403: true, get: 200 as number | 'sporo' };
  o.http.uvek((z) => {
    if (z.metod === 'POST') return s.post403 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
    if (z.url.includes('/invoices/')) {
      if (s.get === 'sporo') return new Promise((r) => setTimeout(() => r(json(200, 'null')), 300));
      return json(s.get, s.get === 200 ? 'null' : {});
    }
    return json(200, ODGOVOR_STATUS);
  });
  return s;
}

describe('R5-1 nepoznat ishod: odbacivanje samo uz potvrdu „ne postoji kod PU“', () => {
  it('GET 500 posle 24 h: bez potvrde se ne odbacuje i ne nastaje drugi račun', async () => {
    const o = await okruzenje();
    const { potpisano, s } = pfr(o);
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(25 * SAT);
    expect(await greska(o.servis.odbaci('k1', BEZ))).toBe('NEDOZVOLJENA_RADNJA');
    expect((await o.servis.zapis('k1'))!.stanje).toBe('RECONCILING');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).kljuc).toBe('k1');
    expect(potpisano.size).toBe(1);
  });

  it('GET 403 odmah posle mirovanja: bez potvrde se ne odbacuje', async () => {
    const o = await okruzenje();
    const { s } = pfr(o);
    await o.servis.izdaj(zahtev());
    s.get = '403';
    o.sat.pomeri(5 * MIN);
    expect(await greska(o.servis.odbaci('k1', BEZ))).toBe('NEDOZVOLJENA_RADNJA');
    expect((await o.servis.zapis('k1'))!.stanje).toBe('RECONCILING');
  });

  it('uz potvrdu: dokaz ide u dnevnik; provera se nastavlja dnevno i posle 7 dana; kasni nalaz traži storno', async () => {
    const o = await okruzenje();
    const { s } = pfr(o);
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(25 * SAT);
    const z = await o.servis.odbaci('k1', POTVRDA);
    expect([z.stanje, z.odluka?.dokazNePostoji]).toEqual(['OTKAZAN', POTVRDA.potvrdaNePostoji.dokaz]);
    expect((await dogadjaji(o, 'k1')).find((t) => t.dogadjaj === 'operater_potvrdio_ne_postoji')?.detalj).toContain('Portal PU');

    s.get = 'nema';
    for (let dan = 1; dan <= 12; dan++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    const getovi = () => o.http.zahtevi.filter((x) => x.metod === 'GET' && x.url.includes('/invoices/')).length;
    const pre = getovi();
    o.sat.pomeri(SAT);
    await o.servis.naknadnaProvera(); // ne češće od jednom dnevno
    expect(getovi()).toBe(pre);

    s.get = 'ok';
    o.sat.pomeri(DAN);
    await o.servis.naknadnaProvera();
    const kraj = (await o.servis.zapis('k1'))!;
    expect(kraj.stanje).toBe('FISCALIZED');
    expect(kraj.razlozi.map((r) => r.kod)).toContain('potreban_storno');
    expect(alarmi(o)).toContain('potreban_storno');
  });

  it('accept sa brojem sa portala PU kad PFR ne daje odgovor', async () => {
    const o = await okruzenje();
    const { s } = pfr(o);
    await o.servis.izdaj(zahtev());
    s.get = '500';
    o.sat.pomeri(5 * MIN);
    const o1 = { operater: 'ana', razlog: 'nađen na portalu', pfrBroj: 'AB12CD34-Dt1Ov2o0-101' };
    expect(await greska(o.servis.prihvati('k1', o1))).toBe('NEPOZNAT_RACUN');
    expect(await greska(o.servis.prihvati('k1', { ...o1, pfrBroj: 'ZZ99ZZ99-Dt1Ov2o0-1', saPortala: { vreme: o.sat.sad() } }))).toBe('NEDOZVOLJENA_RADNJA');
    const z = await o.servis.prihvati('k1', { ...o1, saPortala: { vreme: o.sat.sad() } });
    expect([z.stanje, z.rezultat?.pfrBroj, z.rezultat?.totalCounter]).toEqual(['FISCALIZED', o1.pfrBroj, 101]);
    expect(z.razlozi.map((r) => r.kod)).toContain('rezultat_uneo_operater');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).kljuc).toBe('k1');
  });

  it('naknadna provera bez odgovora za mogući potpis ne prestaje posle 7 dana; alarm jednom', async () => {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev());
    s.get = 503;
    for (let dan = 0; dan < 11; dan++) {
      o.sat.pomeri(DAN + MIN);
      await o.servis.naknadnaProvera();
    }
    expect(alarmi(o).filter((a) => a === 'naknadna_neproverena')).toHaveLength(1);
    s.get = 200;
    o.sat.pomeri(DAN + MIN);
    expect((await o.servis.naknadnaProvera()).provereno).toBe(1);
  });
});

describe('R5-2 rok od 7 dana teče od kraja slanja, ne od poslednje izmene', () => {
  it('izmena zapisa posle 6 dana ne pomera rok', async () => {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev());
    s.get = 503;
    o.sat.pomeri(20 * MIN);
    await o.servis.naknadnaProvera();
    o.sat.pomeri(6 * DAN);
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_BLOKIRANA'); // upisuje razlog
    o.sat.pomeri(25 * SAT);
    await o.servis.naknadnaProvera();
    expect(alarmi(o)).toContain('naknadna_neproverena');
  });
});

describe('R5-3 blokada samo kad i naknadna provera nije uspela', () => {
  it('završene provere se ne ponavljaju: jedan 503 ne blokira prodaju', async () => {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(20 * MIN);
    await o.servis.naknadnaProvera();
    o.sat.pomeri(25 * SAT);
    await o.servis.naknadnaProvera();
    s.post403 = false;
    s.get = 503;
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('FISCALIZED');
    expect(alarmi(o)).not.toContain('prodaja_blokirana');
  });

  it('bez neuspele naknadne provere prolazna greška ostaje prolazna i posle 24 h', async () => {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(25 * SAT);
    s.get = 503;
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect(alarmi(o)).toEqual([]);
  });

  it('istekao rok za GET je prolazan i kad je naknadna provera ranije pala', async () => {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev());
    s.get = 503;
    o.sat.pomeri(25 * SAT);
    await o.servis.naknadnaProvera();
    s.get = 'sporo';
    expect(await greska(instanca(o, { rokProvereMs: 100 }).izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect(alarmi(o)).not.toContain('prodaja_blokirana');
  });

  it('alarm je po razlogu: nov razlog se prijavljuje, isti ne', async () => {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev());
    s.get = 503;
    o.sat.pomeri(25 * SAT);
    await o.servis.naknadnaProvera();
    for (const k of ['k2', 'k3']) await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: k })));
    s.get = 403;
    for (const k of ['k4', 'k5']) await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: k })));
    expect(alarmi(o).filter((a) => a === 'prodaja_blokirana')).toHaveLength(2);
  });

  it('rok je po generaciji: spore provere ranijih generacija ne troše rok sledećoj', async () => {
    const o = await okruzenje();
    let kasni = 0;
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return new Promise((r) => setTimeout(() => r(json(200, 'null')), kasni));
      return json(200, ODGOVOR_STATUS);
    });
    const s = instanca(o, { rokProvereMs: 250 });
    await s.izdaj(zahtev());
    await s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    kasni = 150;
    expect((await s.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))).stanje).toBe('REJECTED');
  });
});

describe('R5-4 niz totalCounter ide po requestedBy', () => {
  it('dva sertifikata kroz isti V-PFR nisu rupa', async () => {
    const M1 = emostMesto({ id: 'k1', jid: 'AAAA1111', sertifikatRef: 'sert/k1', vpfrUrl: 'https://vpfr-1.test.invalid' });
    const M2 = emostMesto({ id: 'k2', jid: 'BBBB2222', sertifikatRef: 'sert/k2', vpfrUrl: 'https://vpfr-2.test.invalid' });
    const o = await okruzenje({
      mesta: [M1, M2],
      pravila: [pravilo({ redniBroj: 1, cilj: 'k1', prodavnica: 'p1' }), pravilo({ redniBroj: 2, cilj: 'k2', prodavnica: 'p2' }), SVE_OSTALO],
    });
    const brojaci: Record<string, number> = { AAAA1111: 500, BBBB2222: 1 };
    o.http.uvek((z) => {
      if (z.metod !== 'POST') return json(200, ODGOVOR_STATUS);
      const rb = z.url.includes('vpfr-1') ? 'AAAA1111' : 'BBBB2222';
      const t = brojaci[rb]!++;
      return json(200, odgovorIzdat({ requestedBy: rb, signedBy: 'Dt1Ov2o0', invoiceNumber: `${rb}-Dt1Ov2o0-${t}`, totalCounter: t, sdcDateTime: o.sat.sad().toISOString() }));
    });
    for (const [k, p] of [['a1', 'p1'], ['b1', 'p2'], ['a2', 'p1'], ['b2', 'p2']] as const) {
      await o.servis.izdaj(zahtev({ kljucIdempotentnosti: k, porudzbina: k, prodavnica: p }));
    }
    o.sat.pomeri(25 * SAT);
    expect(await o.servis.proveriBrojac()).toBe(0);
  });
});

describe('R5-5 izgubljena brava: zapis se označava i prodaja proverava pod novom bravom pre prvog slanja', () => {
  async function izgubljena() {
    const o = await okruzenje();
    const s = odbija(o);
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k0' }));
    s.post403 = false;
    const stara = o.skladiste.zakljucano.bind(o.skladiste);
    let izgubi = true;
    o.skladiste.zakljucano = async <T>(p: string, f: () => Promise<T>): Promise<T> => {
      const r = await stara(p, f);
      if (!izgubi) return r;
      izgubi = false;
      const { FiskalnaGreska } = await import('../src/domen/greske.js');
      throw new FiskalnaGreska('BRAVA_IZGUBLJENA', 'veza pukla');
    };
    expect(await greska(o.servis.izdaj(zahtev()))).toBe('BRAVA_IZGUBLJENA');
    expect((await o.servis.zapis('k1'))!.razlozi.map((r) => r.kod)).toEqual(['brava_izgubljena']);
    // U međuvremenu se pokazalo da je raniji (403) pokušaj ipak potpisan.
    const inv = odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-7' });
    o.http.uvek((z) => (z.metod === 'GET' && z.url.includes('/invoices/') ? json(200, inv) : json(200, ODGOVOR_STATUS)));
    return o;
  }

  it('ponovljen isti ključ ne šalje', async () => {
    const o = await izgubljena();
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('OTKAZAN');
    expect((await o.servis.zapis('k0'))!.stanje).toBe('FISCALIZED');
    expect(o.pozivi()).toHaveLength(1);
  });

  it('oporavak (worker) ne šalje', async () => {
    const o = await izgubljena();
    o.sat.pomeri(5 * MIN);
    await o.servis.obradiNaCekanju();
    expect((await o.servis.zapis('k1'))!.stanje).toBe('OTKAZAN');
    expect(o.pozivi()).toHaveLength(1);
  });
});

describe('R5-8 naziv avansa', () => {
  const uplata = (o: O, specifikacija: Record<string, number>) =>
    o.servis.otvoriAvans({
      kljuc: 'a1', prodavnica: 'tapete', kanal: 'pos', porudzbina: 'P-1', vremeOdluke: o.sat.sad(), kasir: 'K',
      placanja: [{ naziv: 'Cash', iznos: parseDinari('100') }], iznos: parseDinari('100'),
      oznakeStavki: Object.keys(specifikacija) as never, specifikacija: specifikacija as never,
    });

  it('tenant van PDV-a (sve na oznaci za OE) dobija 13', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    o.pod.tabele = { ...TABELE, pim: { S20: 'Ђ', OE: 'Ђ' } };
    await uplata(o, { S20: parseDinari('100') });
    const telo = JSON.parse(o.pozivi()[0]!.telo ?? '{}') as { items: { name: string }[] };
    expect(telo.items.map((i) => i.name)).toEqual(['13: Аванс']);
  });

  it('kategorije različitih šifara na istoj oznaci: odbija se', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    o.pod.tabele = { ...TABELE, pim: { S20: 'Ђ', S10: 'Ђ' } };
    expect(await greska(uplata(o, { S10: parseDinari('100') }))).toBe('NEISPRAVNO_PODESAVANJE');
    expect(o.pozivi()).toHaveLength(0);
  });

  it('uvoz sa oznakom koje nema u tabeli pada odmah', async () => {
    const o = await okruzenje();
    o.pod.tabele = { ...TABELE, pim: { S20: 'Ђ' } };
    const iznos = parseDinari('100');
    const uvoz = o.servis.uveziAvans({
      porudzbina: 'P-2', fiskalnoMestoId: MESTO.id, izvorniSistem: 'Minimax', pfrBroj: 'XY12XY12-XY12XY12-1', vreme: o.sat.sad(), kasir: 'K',
      placanja: [{ vrsta: VrstaPlacanja.WireTransfer, iznos }], specifikacija: { 'Е': iznos },
    });
    expect(await greska(uvoz)).toBe('NEISPRAVNO_PODESAVANJE');
    expect(await o.skladiste.lanacPorudzbine('P-2')).toBeUndefined();
  });
});
