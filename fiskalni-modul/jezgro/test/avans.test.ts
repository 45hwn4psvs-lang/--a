import { describe, expect, it } from 'vitest';
import type { AvansniLanac } from '../src/domen/avans.js';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseDinari, type Para } from '../src/domen/novac.js';
import { VrstaPlacanja } from '../src/domen/tipovi.js';
import { stanjeLanca, starostDana, zbiroviAvansa } from '../src/servis/avansni-lanac.js';
import type { UplataAvansa } from '../src/servis/fiscal-service.js';
import { json } from '../src/testing.js';
import { emostMesto, pravilo, SVE_OSTALO } from './fiksture.js';
import { D, zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje, pfrPotpisuje } from './fiksture/servis.js';

const din = parseDinari;
const ORD = 'ORD-01RS010703-1012';

function uplata(p: Partial<UplataAvansa> = {}): UplataAvansa {
  return {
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
  };
}

/** Konačni za jedan paket: stavke po indeksu iz porudžbine; plaćanja su samo ostatak posle avansa. */
function konacni(kljuc: string, stavke: number[], iznos: string, ostatak?: string) {
  const sve = zahtev().stavke;
  return zahtev({
    kljucIdempotentnosti: kljuc,
    kanal: 'sajt',
    kasir: 'WEB KASA',
    stavke: stavke.map((i) => sve[i]!),
    placanja: ostatak ? [{ naziv: 'Kartica (banka)', iznos: din(ostatak) }] : [],
    ocekivaniIznos: din(iznos),
  });
}

async function ocekujGresku(p: Promise<unknown>, kod: string) {
  try {
    await p;
  } catch (e) {
    expect(jeFiskalnaGreska(e) && e.kod).toBe(kod);
    return;
  }
  throw new Error(`očekivana greška ${kod}`);
}

async function saAvansom() {
  const o = await okruzenje();
  pfrPotpisuje(o);
  const a1 = await o.servis.otvoriAvans(uplata());
  const a2 = await o.servis.dodajUplatu(uplata({ kljuc: 'a2', iznos: din('20200'), placanja: [{ naziv: 'Kartica (banka)', iznos: din('20200') }] }));
  expect([a1.stanje, a2.stanje]).toEqual(['FISCALIZED', 'FISCALIZED']);
  return { o, a1, a2 };
}

/** Od sledećeg slanja računa: prvo prolazi normalno, drugo dobija zadati odgovor. */
function naDrugomPozivu(o: Awaited<ReturnType<typeof okruzenje>>, odgovor: () => ReturnType<typeof json>) {
  let broj = 0;
  const normalno = o.http.posalji.bind(o.http);
  o.http.posalji = async (z) => {
    if (z.metod === 'POST' && ++broj === 2) {
      o.http.zahtevi.push(z);
      return odgovor();
    }
    return normalno(z);
  };
}

const telo = (o: Awaited<ReturnType<typeof okruzenje>>, i: number) => JSON.parse(o.pozivi()[i]?.telo ?? '{}') as Record<string, unknown>;

describe('avansni lanac', () => {
  it('tok: uplate → delimično zatvoren → zatvoren', async () => {
    const { o, a2 } = await saAvansom();
    expect(telo(o, 0)).toMatchObject({ invoiceType: 'Advance', transactionType: 'Sale', items: [{ name: '10: Аванс', labels: ['Ђ'] }] });
    let av = await o.servis.avans(ORD);
    expect(av?.presek.stanje).toBe('otvoren');
    expect(av?.presek.ukupnoUplaceno).toBe(din('30200'));

    // paket 1: tapete 2 × 14.500
    const [r1, k1] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0], '29000'), poslednji: false });
    expect(r1?.stanje).toBe('FISCALIZED');
    expect(k1?.stanje).toBe('FISCALIZED');
    expect(telo(o, 2)).toMatchObject({ invoiceType: 'Advance', transactionType: 'Refund', referentDocumentNumber: a2.rezultat?.pfrBroj });
    expect(telo(o, 3)).toMatchObject({ invoiceType: 'Normal', transactionType: 'Sale', referentDocumentNumber: r1?.rezultat?.pfrBroj });
    av = await o.servis.avans(ORD);
    expect(av?.presek.stanje).toBe('delimicno_zatvoren');
    expect(av?.presek.preostalo).toEqual({ 'Ђ': din('1200') });

    // poslednji paket: lepak 1.200
    const [r2, k2] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z2', [1], '1200'), poslednji: true });
    expect(r2?.ukupno).toBe(din('1200'));
    expect(k2?.stanje).toBe('FISCALIZED');
    av = await o.servis.avans(ORD);
    expect(av?.presek.stanje).toBe('zatvoren');
    expect(av?.lanac.dokumenti.map((d) => d.vrsta)).toEqual(['uplata', 'uplata', 'zatvaranje', 'konacni', 'zatvaranje', 'konacni']);

    // događaji: avansi i konačni da; refundacija pri zatvaranju ne (nije povraćaj novca)
    expect(o.outbox.dogadjaji.map((d) => [d.vrsta, d.razduziZalihe])).toEqual([
      ['racun.fiskalizovan', false],
      ['racun.fiskalizovan', false],
      ['racun.fiskalizovan', true],
      ['racun.fiskalizovan', true],
    ]);
    await ocekujGresku(o.servis.dodajUplatu(uplata({ kljuc: 'a3', iznos: din('1'), placanja: [{ naziv: 'Kartica (banka)', iznos: din('1') }] })), 'AVANS_ZATVOREN');
  });

  it('refundacija odbijena → konačni se ne šalje, lanac nepromenjen', async () => {
    const { o } = await saAvansom();
    o.http.dodaj(() => json(422, { message: 'odbijeno' }));
    const rez = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(rez).toHaveLength(1);
    expect(rez[0]?.stanje).toBe('REJECTED');
    expect(o.pozivi()).toHaveLength(3);
    expect((await o.servis.avans(ORD))?.presek.stanje).toBe('otvoren');
  });

  it('refundacija nepoznatog ishoda → konačni se ne šalje', async () => {
    const { o } = await saAvansom();
    const { HttpGreska } = await import('../src/portovi/http.js');
    o.http.dodaj(() => new HttpGreska('posle_slanja', 'timeout', 'timeout'));
    const rez = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(rez.map((z) => z.stanje)).toEqual(['RECONCILING']);
    expect(o.pozivi()).toHaveLength(3);
  });

  it('konačni pao → ponovni poziv ne pravi drugu refundaciju; konačni se završava', async () => {
    const { o } = await saAvansom();
    naDrugomPozivu(o, () => json(429, {}));
    const [r, k] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(r?.stanje).toBe('FISCALIZED');
    expect(k?.stanje).toBe('NOT_FISCALIZED');
    let av = await o.servis.avans(ORD);
    expect(av?.lanac.zatvaranjeUToku?.refundacijaZapisId).toBe(r?.id);
    expect(av?.lanac.razlozi.map((x) => x.kod)).toEqual(['konacni_nije_izdat_posle_refundacije']);

    const posts = o.pozivi().length;
    const ponovo = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(ponovo.map((z) => z.id)).toEqual([r?.id, k?.id]);
    expect(o.pozivi()).toHaveLength(posts);

    o.sat.pomeri(120_000);
    await o.servis.obradiNaCekanju();
    av = await o.servis.avans(ORD);
    expect(av?.presek.stanje).toBe('zatvoren');
    expect(av?.lanac.zatvaranjeUToku).toBeUndefined();
    expect(av?.lanac.razlozi).toEqual([]);
    const refundacijeAvansa = o.pozivi().filter((p) => {
      const t = JSON.parse(p.telo ?? '{}') as Record<string, unknown>;
      return t.invoiceType === 'Advance' && t.transactionType === 'Refund';
    });
    expect(refundacijeAvansa).toHaveLength(1);
  });

  it('konačni odbijen → novim ključem ide samo konačni, uz postojeću refundaciju', async () => {
    const { o } = await saAvansom();
    naDrugomPozivu(o, () => json(422, { message: 'odbijeno' }));
    const [r, k] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(k?.stanje).toBe('REJECTED');
    const rez = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1b', [0, 1], '30200'), poslednji: true });
    expect(rez[0]?.id).toBe(r?.id);
    expect(rez[1]?.stanje).toBe('FISCALIZED');
    expect(telo(o, o.pozivi().length - 1)).toMatchObject({ invoiceType: 'Normal', referentDocumentNumber: r?.rezultat?.pfrBroj });
    expect((await o.servis.avans(ORD))?.presek.stanje).toBe('zatvoren');
  });

  it('poslednji ne pokriva preostali avans → za pregled, ništa se ne šalje', async () => {
    const { o } = await saAvansom();
    const posts = o.pozivi().length;
    const [k] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [1], '1200'), poslednji: true });
    expect(k?.stanje).toBe('ZA_PREGLED');
    expect(k?.razlozi.map((r) => r.kod)).toEqual(['avans_ne_odgovara_konacnom']);
    expect(o.pozivi()).toHaveLength(posts);
  });

  it('avans i konačni na istom mestu i kad se pravila promene', async () => {
    const drugo = emostMesto({ id: 'salon-k2', okruzenje: 'produkcija', sertifikatRef: 'sert/salon-k2' });
    const o = await okruzenje({ mesta: [MESTO, drugo] });
    pfrPotpisuje(o);
    await o.servis.otvoriAvans(uplata({ iznos: din('30200'), placanja: [{ naziv: 'Kartica (banka)', iznos: din('30200') }] }));
    o.pod.pravila = [pravilo({ redniBroj: 1, cilj: drugo.id }), SVE_OSTALO];
    const rez = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(rez.map((z) => z.fiskalnoMestoId)).toEqual([MESTO.id, MESTO.id]);
  });

  it('validacije uplate', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    await ocekujGresku(o.servis.otvoriAvans(uplata({ iznos: din('0'), placanja: [] })), 'ZBIR_NULA');
    await ocekujGresku(o.servis.otvoriAvans(uplata({ oznakeStavki: ['S20', 'S10'] })), 'SPECIFIKACIJA_NE_ODGOVARA');
    await ocekujGresku(o.servis.otvoriAvans(uplata({ oznakeStavki: ['S20', 'S10'], specifikacija: { S20: din('5000'), S10: din('4999') } })), 'SPECIFIKACIJA_NE_ODGOVARA');
    await ocekujGresku(o.servis.otvoriAvans(uplata({ specifikacija: { S10: din('10000') } })), 'SPECIFIKACIJA_NE_ODGOVARA');
    await ocekujGresku(o.servis.otvoriAvans(uplata({ placanja: [{ naziv: 'Kartica (banka)', iznos: din('9999.99') }] })), 'PLACANJE_NEJASNO');
    await ocekujGresku(o.servis.dodajUplatu(uplata()), 'NEPOZNAT_LANAC');
    expect(o.pozivi()).toHaveLength(0);

    const a = await o.servis.otvoriAvans(uplata());
    expect(await o.servis.otvoriAvans(uplata())).toEqual(a);
    await ocekujGresku(o.servis.otvoriAvans(uplata({ kljuc: 'drugi' })), 'NEDOZVOLJENA_RADNJA');
    await ocekujGresku(o.servis.dodajUplatu(uplata({ kljuc: 'a2', iznos: din('20201'), placanja: [{ naziv: 'Kartica (banka)', iznos: din('20201') }] })), 'AVANS_CEO_UPLACEN');
  });

  it('više oznaka: specifikacija daje red po oznaci', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    const a = await o.servis.otvoriAvans(uplata({ oznakeStavki: ['S20', 'S10'], specifikacija: { S20: din('6000'), S10: din('4000') } }));
    expect(a.stanje).toBe('FISCALIZED');
    expect((telo(o, 0).items as { name: string }[]).map((i) => i.name)).toEqual(['10: Аванс', '11: Аванс']);
    expect((await o.servis.avans(ORD))?.presek.uplaceno).toEqual({ 'Ђ': din('6000'), 'Е': din('4000') });
  });

  it('povraćaj avansa kupcu: obavezan kupac, zatvara lanac, događaj refundacija.izvrsena', async () => {
    const { o } = await saAvansom();
    await ocekujGresku(o.servis.vratiAvans(ORD, { kljuc: 'v1', kupac: { buyerId: '' } }), 'REFUNDACIJA_BEZ_KUPCA');
    const v = await o.servis.vratiAvans(ORD, { kljuc: 'v1', kupac: { buyerId: '20:AB12345' } });
    expect(v.stanje).toBe('FISCALIZED');
    expect(telo(o, 2)).toMatchObject({ invoiceType: 'Advance', transactionType: 'Refund', buyerId: '20:AB12345', payment: [{ paymentType: VrstaPlacanja.Card, amount: 30200 }] });
    expect((await o.servis.avans(ORD))?.presek.stanje).toBe('zatvoren');
    expect(o.outbox.dogadjaji.at(-1)).toMatchObject({ vrsta: 'refundacija.izvrsena', razduziZalihe: false });
    expect(await o.servis.vratiAvans(ORD, { kljuc: 'v1', kupac: { buyerId: '20:AB12345' } })).toEqual(v);
  });
});

describe('uvoz avansa', () => {
  const uvoz = (p: Partial<Parameters<Awaited<ReturnType<typeof okruzenje>>['servis']['uveziAvans']>[0]> = {}) => ({
    porudzbina: ORD,
    fiskalnoMestoId: MESTO.id,
    izvorniSistem: 'Minimax',
    pfrBroj: 'XY12XY12-XY12XY12-77',
    vreme: new Date('2026-11-20T10:00:00Z'),
    kasir: 'WEB KASA',
    placanja: [{ vrsta: VrstaPlacanja.WireTransfer, iznos: din('30200') }],
    specifikacija: { 'Ђ': din('30200') } as Record<string, Para>,
    ...p,
  });

  it('razlika od jedne pare → odbijen, ništa se ne čuva', async () => {
    const o = await okruzenje();
    await ocekujGresku(o.servis.uveziAvans(uvoz({ specifikacija: { 'Ђ': din('30199.99') } })), 'SPECIFIKACIJA_NE_ODGOVARA');
    expect(await o.servis.avans(ORD)).toBeUndefined();
  });

  it('uvezen lanac se zatvara našim računima; posle toga brisanje je odbijeno', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    const l = await o.servis.uveziAvans(uvoz());
    expect(l.uvezen).toBe(true);
    const [r, k] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1', [0, 1], '30200'), poslednji: true });
    expect(telo(o, 0)).toMatchObject({ invoiceType: 'Advance', transactionType: 'Refund', referentDocumentNumber: 'XY12XY12-XY12XY12-77', payment: [{ paymentType: VrstaPlacanja.WireTransfer, amount: 30200 }] });
    expect([r?.stanje, k?.stanje]).toEqual(['FISCALIZED', 'FISCALIZED']);
    await ocekujGresku(o.servis.obrisiUvezeniLanac(ORD), 'UVEZEN_LANAC_IMA_RACUNE');
  });

  it('uvezen lanac bez računa može da se obriše', async () => {
    const o = await okruzenje();
    await o.servis.uveziAvans(uvoz());
    await ocekujGresku(o.servis.uveziAvans(uvoz()), 'NEDOZVOLJENA_RADNJA');
    await o.servis.obrisiUvezeniLanac(ORD);
    expect(await o.servis.avans(ORD)).toBeUndefined();
  });
});

describe('pokazatelji avansa', () => {
  const l: AvansniLanac = {
    id: 'l', porudzbina: 'o', fiskalnoMestoId: 'm', uvezen: false, razlozi: [],
    dokumenti: [
      { vrsta: 'uplata', pfrBroj: '1', vreme: new Date('2026-12-01T10:00:00Z'), poOznaci: { 'Ђ': din('100') }, placanja: [], stope: { 'Ђ': 2000 } },
      { vrsta: 'zatvaranje', pfrBroj: '2', vreme: new Date('2026-12-05T10:00:00Z'), poOznaci: { 'Ђ': din('40') }, placanja: [], stope: { 'Ђ': 2000 } },
      { vrsta: 'povracaj', pfrBroj: '3', vreme: new Date('2026-12-10T10:00:00Z'), poOznaci: { 'Ђ': din('10') }, placanja: [], stope: { 'Ђ': 2000 } },
    ],
  };
  it('stanje, starost od prve uplate, zbirovi po periodu', () => {
    expect(stanjeLanca(l)).toMatchObject({ stanje: 'delimicno_zatvoren', preostalo: { 'Ђ': din('50') } });
    expect(starostDana(l, new Date('2026-12-13T09:00:00Z'))).toBe(11);
    expect(zbiroviAvansa([l], new Date('2026-12-01'), new Date('2026-12-08'))).toEqual({ uplaceno: din('100'), zatvoreno: din('40'), vraceno: din('0') });
  });
});
