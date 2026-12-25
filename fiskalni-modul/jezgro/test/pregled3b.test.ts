// Ostale stavke trećeg i proširenog Opus pregleda (ispravke duplikata, avans, odluke operatera, brojač).
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseDinari } from '../src/domen/novac.js';
import { VrstaPlacanja } from '../src/domen/tipovi.js';
import { FiscalService, type OpcijeServisa, type UplataAvansa } from '../src/servis/fiscal-service.js';
import { HttpGreska } from '../src/portovi/http.js';
import { json } from '../src/testing.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { D, zahtev } from './fiksture/racun.js';
import { okruzenje, pfrPotpisuje } from './fiksture/servis.js';
import { lazniVpfr } from './fiksture/vpfr.js';

const din = parseDinari;
const MIN = 120_000;
const MINUT = 60_000;
const SAT = 60 * MINUT;
const ORD = 'ORD-01RS010703-1012';
type Okruzenje = Awaited<ReturnType<typeof okruzenje>>;

async function greska(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return jeFiskalnaGreska(e) ? e.kod : String(e);
  }
  return 'bez greške';
}
const drugaInstanca = (o: Okruzenje, p: Partial<OpcijeServisa> = {}) =>
  new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', ...p });
const alarmi = (o: Okruzenje) => o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']);
const telo = (o: Okruzenje, i: number) => JSON.parse(o.pozivi()[i]?.telo ?? '{}') as { items: { name: string }[]; payment: { amount: number; paymentType: number }[]; invoiceType: string; transactionType: string };

const uplata = (p: Partial<UplataAvansa> = {}): UplataAvansa => ({
  kljuc: 'a1',
  prodavnica: 'tapete',
  kanal: 'sajt',
  porudzbina: ORD,
  vremeOdluke: D,
  kasir: 'WEB KASA',
  placanja: [{ naziv: 'Kartica (banka)', iznos: din('10000') }],
  iznos: din('10000'),
  oznakeStavki: ['S20'],
  ukupnoPorudzbine: din('30200'),
  ...p,
});
const konacni = (ostatak: string, p = {}) =>
  zahtev({ kljucIdempotentnosti: 'z1', kanal: 'sajt', kasir: 'WEB KASA', placanja: [{ naziv: 'Kartica (banka)', iznos: din(ostatak) }], ...p });

describe('konačni posle avansa (E1)', () => {
  it('PFR dobija samo ostatak; zapis nosi avans; refundacija vraća i deo plaćen avansom', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    await o.servis.otvoriAvans(uplata());
    expect(await greska(o.servis.zatvoriAvans(ORD, { zahtev: konacni('30200'), poslednji: true }))).toBe('PLACANJE_NEJASNO');
    expect(o.pozivi()).toHaveLength(1);
    const [, k] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('20200'), poslednji: true });
    expect(k?.stanje).toBe('FISCALIZED');
    expect(telo(o, 2).payment).toEqual([{ paymentType: VrstaPlacanja.Card, amount: 20200 }]);
    expect(k?.avans?.placeno).toBe(din('10000'));
    expect(k?.pripremljen?.avans?.placeno).toBe(din('10000'));
    await o.servis.refundiraj(k!.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } });
    expect(telo(o, 3).payment).toEqual([{ paymentType: VrstaPlacanja.Card, amount: 30200 }]);
  });
});

describe('duplikat avansa i refundacije (E3, nalaz 4)', () => {
  async function duplaUplata() {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 3 * MIN, odgovor: 'timeout' } : {}));
    await o.servis.otvoriAvans(uplata());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('a1');
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('a1');
    await o.servis.obradiNaCekanju();
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera();
    const original = (await o.servis.zapis('a1'))!;
    const duplikat = (await o.skladiste.sviZapisi()).find((x) => x.duplikatOd === original.id)!;
    return { o, pfr, original, duplikat };
  }

  it('lanac se ne zatvara i ne vraća dok se duplikat avansa ne stornira', async () => {
    const { o, pfr, duplikat } = await duplaUplata();
    expect((await o.servis.avans(ORD))!.duplikati.map((d) => d.id)).toEqual([duplikat.id]);
    expect(await greska(o.servis.zatvoriAvans(ORD, { zahtev: konacni('20200'), poslednji: true }))).toBe('POSTOJI_DUPLIKAT');
    expect(await greska(o.servis.vratiAvans(ORD, { kljuc: 'v1', kupac: { buyerId: '20:AB12345' } }))).toBe('POSTOJI_DUPLIKAT');
    const s = await o.servis.storno(duplikat.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'dupli avansni račun' });
    expect([s.vrsta, s.transakcija, s.stanje, s.lanacId]).toEqual(['Advance', 'Refund', 'FISCALIZED', undefined]);
    expect((await o.servis.avans(ORD))!.duplikati).toEqual([]);
    expect((await o.servis.zatvoriAvans(ORD, { zahtev: konacni('20200'), poslednji: true })).map((z) => z.stanje)).toEqual(['FISCALIZED', 'FISCALIZED']);
    expect(pfr.svi('Advance/Refund')).toHaveLength(2);
  });

  it('duplirana refundacija se ispravlja prodajom, koja nije nova prodaja i ne vraća robu', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 2 ? { potpisPosleMs: 3 * MIN, odgovor: 'timeout' } : {}));
    const a = await o.servis.izdaj(zahtev());
    const povrat = { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } };
    await o.servis.refundiraj(a.rezultat!.pfrBroj, povrat);
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('r1');
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('r1');
    await o.servis.obradiNaCekanju();
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera();
    const r = (await o.servis.zapis('r1'))!;
    const dup = (await o.skladiste.sviZapisi()).find((x) => x.duplikatOd === r.id)!;
    expect(dup.transakcija).toBe('Refund');
    const s = await o.servis.storno(dup.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'dupla refundacija' });
    expect([s.transakcija, s.stanje, s.ispravljaDuplikat]).toEqual(['Sale', 'FISCALIZED', r.id]);
    const d = o.outbox.dogadjaji.at(-1)!;
    expect([d.vrsta, d.razduziZalihe, d.duplikatOd]).toEqual(['storno.izvrsen', false, r.id]);
    expect(await greska(o.servis.storno(s.rezultat!.pfrBroj, { kljuc: 's2', razlog: 'x' }))).toBe('NEDOZVOLJENA_RADNJA');
    expect(await greska(o.servis.refundiraj(s.rezultat!.pfrBroj, { kljuc: 'r9', kupac: povrat.kupac }))).toBe('NEDOZVOLJENA_RADNJA');
    expect(pfr.svi('Normal/Sale')).toHaveLength(2);
  });
});

describe('odluke operatera (nalaz 8)', () => {
  it('odluka i promena stanja idu u jednom upisu; dve instance ne odlučuju uporedo', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return new HttpGreska('posle_slanja', 'timeout', 'rok');
      if (z.url.includes('/invoices/')) return json(403, {});
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    const upisi: string[][] = [];
    const sacuvaj = o.skladiste.sacuvaj.bind(o.skladiste);
    o.skladiste.sacuvaj = async (z, tok) => {
      upisi.push([z.stanje, ...(tok ?? []).map((t) => t.dogadjaj)]);
      return sacuvaj(z, tok);
    };
    const ishodi = await Promise.all([
      greska(o.servis.odbaci('k1', { operater: 'ana', razlog: 'nema ga kod PU', nalog: 'kljuc-1', potvrdaNePostoji: { dokaz: 'portal PU' } })),
      greska(drugaInstanca(o).odbaci('k1', { operater: 'mira', razlog: 'isto', potvrdaNePostoji: { dokaz: 'portal PU' } })),
    ]);
    // Druga instanca čeka bravu i zatiče odluku: ne upisuje ništa.
    expect(ishodi).toEqual(['bez greške', 'bez greške']);
    expect(upisi).toEqual([['OTKAZAN', 'operater_potvrdio_ne_postoji', 'operater_odbacio', 'otkazan']]);
    expect((await o.servis.zapis('k1'))!.odluka).toMatchObject({ operater: 'ana', nalog: 'kljuc-1' });
  });
});

describe('order_ref i obuka (nalaz 9, E10)', () => {
  it('razmaci i drugi Unicode zapis su ista porudžbina', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev({ porudzbina: 'Porud\u017ebina-1' }));
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2', porudzbina: '  Porudz\u030cbina-1 ' }));
    expect(b.id).toBe(a.id);
    expect(pfr.svi()).toHaveLength(1);
  });

  it('obuka ide PFR-u kao Training i ne zauzima pravu prodaju', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const t = await o.servis.izdaj(zahtev(), { vrsta: 'Training' });
    const n = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect([t.vrsta, t.pripremljen?.vrsta, n.vrsta, t.id === n.id]).toEqual(['Training', 'Training', 'Normal', false]);
    expect(telo(o, 0).invoiceType).toBe('Training');
    expect(pfr.svi()).toHaveLength(2);
  });
});

describe('ESIR broj i niz brojača (E9, ostalo)', () => {
  it('račun nosi ESIR broj pokušaja koji ga je izdao', async () => {
    const o = await okruzenje();
    lazniVpfr(o, (i) => (i === 1 ? { odgovor: 'timeout' } : {}));
    await drugaInstanca(o, { esirBroj: '1234/1.0' }).izdaj(zahtev());
    o.sat.pomeri(MIN);
    const z = await drugaInstanca(o, { esirBroj: '1234/2.0' }).proveriKodPU('k1');
    expect([z.stanje, z.esirBroj]).toEqual(['FISCALIZED', '1234/1.0']);
    expect(z.rezultat).not.toHaveProperty('esirBroj');
  });

  it('rupa u `totalCounter` starija od 24 h se prijavljuje jednom', async () => {
    const o = await okruzenje();
    const brojevi = [1, 2, 4];
    let n = 0;
    o.http.uvek((z) => {
      if (z.metod !== 'POST') return json(200, ODGOVOR_STATUS);
      const t = brojevi[n++]!;
      return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${t}`, totalCounter: t, sdcDateTime: o.sat.sad().toISOString() }));
    });
    for (let i = 0; i < 3; i++) await o.servis.izdaj(zahtev({ kljucIdempotentnosti: `k${i}`, porudzbina: `P-${i}` }));
    expect(await o.servis.proveriBrojac()).toBe(0);
    o.sat.pomeri(25 * SAT);
    expect(await o.servis.proveriBrojac()).toBe(1);
    expect(await o.servis.proveriBrojac()).toBe(0);
    expect(alarmi(o)).toEqual(['rupa_u_brojacu']);
  });
});
