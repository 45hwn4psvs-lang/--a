import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseKolicina } from '../src/domen/kolicina.js';
import { parseDinari } from '../src/domen/novac.js';
import { VrstaPlacanja } from '../src/domen/tipovi.js';
import type { ZapisRacuna } from '../src/domen/zapis.js';
import { sastaviRacun } from '../src/racun/sastavljanje.js';
import { izvedeniRacun } from '../src/servis/refundacija.js';
import { STOPE, TABELE, zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje, pfrPotpisuje } from './fiksture/servis.js';

const KUPAC = { buyerId: '20:AB12345' };

async function ocekujGresku(p: Promise<unknown> | (() => unknown), kod: string) {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(jeFiskalnaGreska(e) && e.kod).toBe(kod);
    return;
  }
  throw new Error(`očekivana greška ${kod}`);
}

async function saOriginalom(z = zahtev()) {
  const o = await okruzenje();
  pfrPotpisuje(o);
  const original = await o.servis.izdaj(z);
  expect(original.stanje).toBe('FISCALIZED');
  return { o, original, pfr: original.rezultat!.pfrBroj };
}

const telo = (o: Awaited<ReturnType<typeof okruzenje>>, i: number) => JSON.parse(o.pozivi()[i]?.telo ?? '{}') as Record<string, unknown>;

describe('refundacija', () => {
  it('bez kupca pada (REFUNDACIJA_BEZ_KUPCA), PFR se ne zove', async () => {
    const { o, pfr } = await saOriginalom();
    await ocekujGresku(o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: { buyerId: ' ' } }), 'REFUNDACIJA_BEZ_KUPCA');
    expect(o.pozivi()).toHaveLength(1);
  });

  it('sastavljanje refundacije ili kopije bez reference pada (BEZ_REFERENCE)', async () => {
    await ocekujGresku(() => sastaviRacun(zahtev(), MESTO, STOPE, TABELE, { vrsta: 'Normal', transakcija: 'Refund' }), 'BEZ_REFERENCE');
    const r = sastaviRacun(zahtev(), MESTO, STOPE, TABELE, { vrsta: 'Normal', transakcija: 'Sale' });
    if (!r.ok) throw new Error('fikstura');
    // @ts-expect-error namerno bez reference
    await ocekujGresku(() => izvedeniRacun(r.racun, { vrsta: 'Copy', transakcija: 'Sale' }), 'BEZ_REFERENCE');
  });

  it('cela refundacija: isto mesto, referenca i kupac u telu, događaj sa stavkama', async () => {
    const { o, original, pfr } = await saOriginalom();
    const [r, ...ostalo] = await o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC });
    expect(ostalo).toHaveLength(0);
    expect(r?.stanje).toBe('FISCALIZED');
    expect(r?.transakcija).toBe('Refund');
    expect(r?.fiskalnoMestoId).toBe(original.fiskalnoMestoId);
    expect(r?.originalId).toBe(original.id);
    expect(r?.razlozi).toEqual([]);
    expect(telo(o, 1)).toMatchObject({ transactionType: 'Refund', buyerId: '20:AB12345', referentDocumentNumber: pfr });
    const d = o.outbox.dogadjaji.at(-1);
    expect(d).toMatchObject({ vrsta: 'refundacija.izvrsena', razduziZalihe: true });
    expect(d?.stavke.map((s) => s.kolicina)).toEqual([2000, 1000]);
  });

  it('dve delimične, pa treća preko originala pada', async () => {
    const { o, pfr } = await saOriginalom();
    const jedan = parseKolicina('1');
    const a = await o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC, stavke: [{ stavka: 0, kolicina: jedan }] });
    const b = await o.servis.refundiraj(pfr, { kljuc: 'r2', kupac: KUPAC, stavke: [{ stavka: 0, kolicina: jedan }] });
    expect(a[0]?.ukupno).toBe(parseDinari('14500'));
    expect(b[0]?.stanje).toBe('FISCALIZED');
    await ocekujGresku(o.servis.refundiraj(pfr, { kljuc: 'r3', kupac: KUPAC, stavke: [{ stavka: 0, kolicina: jedan }] }), 'KOLICINA_PREKO_ORIGINALA');
    // ostatak (lepak) i dalje može
    const c = await o.servis.refundiraj(pfr, { kljuc: 'r4', kupac: KUPAC });
    expect(c[0]?.refundiraneStavke).toEqual([{ stavka: 1, kolicina: jedan }]);
    await ocekujGresku(o.servis.refundiraj(pfr, { kljuc: 'r5', kupac: KUPAC }), 'KOLICINA_PREKO_ORIGINALA');
  });

  it('istovremene refundacije istog originala ne prelaze original', async () => {
    const { o, pfr } = await saOriginalom();
    const dva = parseKolicina('2');
    const rez = await Promise.allSettled([
      o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC, stavke: [{ stavka: 0, kolicina: dva }] }),
      o.servis.refundiraj(pfr, { kljuc: 'r2', kupac: KUPAC, stavke: [{ stavka: 0, kolicina: dva }] }),
    ]);
    expect(rez.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('isti ključ ne pravi drugu refundaciju', async () => {
    const { o, pfr } = await saOriginalom();
    const a = await o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC });
    const b = await o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC });
    expect(b).toEqual(a);
    expect(o.pozivi()).toHaveLength(2);
    await ocekujGresku(o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: { buyerId: '20:ZZ99999' } }), 'KLJUC_DRUGO_TELO');
  });

  it('gotovina daje dva dokumenta: refundacija i kopija sa potpisom kupca', async () => {
    const { o, pfr } = await saOriginalom(zahtev({ placanja: [{ naziv: 'Cash', iznos: parseDinari('30200') }] }));
    const [r, k] = await o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC });
    expect(r?.pripremljen?.placanja).toEqual([{ vrsta: VrstaPlacanja.Cash, iznos: parseDinari('30200') }]);
    expect(k?.vrsta).toBe('Copy');
    expect(k?.transakcija).toBe('Refund');
    expect(k?.potpisKupca).toBe(true);
    expect(k?.referenca?.pfrBroj).toBe(r?.rezultat?.pfrBroj);
    expect(telo(o, 2)).toMatchObject({ invoiceType: 'Copy', transactionType: 'Refund', referentDocumentNumber: r?.rezultat?.pfrBroj });
    // kopija ne pravi događaj (ni zalihe ni novac)
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['racun.fiskalizovan', 'refundacija.izvrsena']);
  });

  it('više načina plaćanja, delimična refundacija bez plaćanja → PLACANJE_NEJASNO', async () => {
    const { o, pfr } = await saOriginalom(
      zahtev({ placanja: [{ naziv: 'Cash', iznos: parseDinari('10000') }, { naziv: 'Kartica (banka)', iznos: parseDinari('20200') }] }),
    );
    await ocekujGresku(o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC, stavke: [{ stavka: 1, kolicina: parseKolicina('1') }] }), 'PLACANJE_NEJASNO');
    const [r] = await o.servis.refundiraj(pfr, {
      kljuc: 'r2', kupac: KUPAC, stavke: [{ stavka: 1, kolicina: parseKolicina('1') }],
      placanja: [{ vrsta: VrstaPlacanja.Card, iznos: parseDinari('1200') }],
    });
    expect(r?.stanje).toBe('FISCALIZED');
  });

  it('original koji je izdao Minimax → IZDAO_MINIMAX', async () => {
    const o = await okruzenje();
    const z: ZapisRacuna = {
      id: 'm1', kljuc: 'm1', hesTela: 'h', requestId: 'm1', provajder: 'minimax', vrsta: 'Normal', transakcija: 'Sale',
      prodavnica: 'tapete', kanal: 'sajt', porudzbina: 'ORD-1', kasir: 'WEB KASA', stanje: 'FISCALIZED', razlozi: [], pokusaji: 1,
      rezultat: { pfrBroj: 'MM-MM-1', brojac: '1', sdcDateTime: new Date(0), ukupno: parseDinari('1'), porezi: [], verificationUrl: '', journal: '' },
      kreiran: new Date(0), azuriran: new Date(0), verzija: 1,
    };
    await o.skladiste.sacuvaj(z);
    await ocekujGresku(o.servis.refundiraj('MM-MM-1', { kljuc: 'r1', kupac: KUPAC }), 'IZDAO_MINIMAX');
    await ocekujGresku(o.servis.kopija('MM-MM-1', { kljuc: 'k1' }), 'IZDAO_MINIMAX');
    await ocekujGresku(o.servis.storno('MM-MM-1', { kljuc: 's1', razlog: 'greška' }), 'IZDAO_MINIMAX');
  });

  it('nepoznat PFR broj → NEPOZNAT_RACUN', async () => {
    const o = await okruzenje();
    await ocekujGresku(o.servis.refundiraj('X-X-1', { kljuc: 'r1', kupac: KUPAC }), 'NEPOZNAT_RACUN');
  });
});

describe('kopija', () => {
  it('nosi referencu, istu transakciju i ne pravi događaj', async () => {
    const { o, pfr } = await saOriginalom();
    const k = await o.servis.kopija(pfr, { kljuc: 'kop1' });
    expect(k.stanje).toBe('FISCALIZED');
    expect(k.vrsta).toBe('Copy');
    expect(k.transakcija).toBe('Sale');
    expect(k.referenca?.pfrBroj).toBe(pfr);
    expect(telo(o, 1)).toMatchObject({ invoiceType: 'Copy', transactionType: 'Sale', referentDocumentNumber: pfr });
    expect(o.outbox.dogadjaji).toHaveLength(1);
  });

  it('kopija kopije nije dozvoljena', async () => {
    const { o, pfr } = await saOriginalom();
    const k = await o.servis.kopija(pfr, { kljuc: 'kop1' });
    await ocekujGresku(o.servis.kopija(k.rezultat!.pfrBroj, { kljuc: 'kop2' }), 'NEDOZVOLJENA_RADNJA');
  });
});

describe('storno', () => {
  it('bez razloga pada', async () => {
    const { o, pfr } = await saOriginalom();
    await ocekujGresku(o.servis.storno(pfr, { kljuc: 's1', razlog: '  ' }), 'STORNO_BEZ_RAZLOGA');
    expect(o.pozivi()).toHaveLength(1);
  });

  it('puna refundacija sa PIB-om prodavca kao kupcem, događaj storno.izvrsen', async () => {
    const { o, pfr } = await saOriginalom();
    const s = await o.servis.storno(pfr, { kljuc: 's1', razlog: 'Pogrešan kupac na računu' });
    expect(s.stanje).toBe('FISCALIZED');
    expect(s.razlogStorna).toBe('Pogrešan kupac na računu');
    expect(s.ukupno).toBe(parseDinari('30200'));
    expect(telo(o, 1)).toMatchObject({ transactionType: 'Refund', buyerId: '10:100000000', referentDocumentNumber: pfr });
    expect(o.outbox.dogadjaji.at(-1)?.vrsta).toBe('storno.izvrsen');
  });

  it('posle delimične refundacije storno nije moguć', async () => {
    const { o, pfr } = await saOriginalom();
    await o.servis.refundiraj(pfr, { kljuc: 'r1', kupac: KUPAC, stavke: [{ stavka: 1, kolicina: parseKolicina('1') }] });
    await ocekujGresku(o.servis.storno(pfr, { kljuc: 's1', razlog: 'greška' }), 'NEDOZVOLJENA_RADNJA');
  });
});
