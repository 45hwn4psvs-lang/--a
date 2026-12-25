// Regresije nalaza iz docs/pregledi/2026-12-25-opus-pregled-2.md. Pravilo: nikad dva računa za jednu prodaju, nikad izgubljen.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseDinari as din } from '../src/domen/novac.js';
import { parseKolicina } from '../src/domen/kolicina.js';
import { HttpGreska } from '../src/portovi/http.js';
import { TaxCoreProvider } from '../src/provajderi/taxcore-provider.js';
import { FiscalService, type OpcijeServisa } from '../src/servis/fiscal-service.js';
import { json, MemorijskeTajne } from '../src/testing.js';
import { LOZINKA, odgovorIzdat, ODGOVOR_STATUS, PAK, PFX } from './fiksture/pfr.js';
import { D, zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje } from './fiksture/servis.js';
import { lazniVpfr } from './fiksture/vpfr.js';

const MIN = 120_000; // podrazumevani period mirovanja
const MINUT = 60_000;
const ORD = 'ORD-01RS010703-1012';
const KUPAC = { buyerId: '20:AB12345' };
const OPERATER = { operater: 'ana', razlog: 'provereno na portalu PU' };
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

const fiskalizovani = (o: Okruzenje) => o.outbox.dogadjaji.filter((d) => d.vrsta === 'racun.fiskalizovan');
const alarmi = (o: Okruzenje, alarm: string) => o.log.zapisi.filter((z) => z.polja?.['alarm'] === alarm);

/** Svaki račun kod PU ima tačno jedan zapis kod nas. */
async function sveUpisano(o: Okruzenje, puRacuni: string[]) {
  const nasi = (await o.skladiste.sviZapisi()).flatMap((z) => (z.rezultat ? [z.rezultat.pfrBroj] : []));
  expect(nasi.sort()).toEqual([...puRacuni].sort());
}

const manja = (kljuc: string, p: Partial<ReturnType<typeof zahtev>> = {}) =>
  zahtev({
    kljucIdempotentnosti: kljuc,
    stavke: [{ naziv: 'Valjak kom', kolicina: parseKolicina('1'), cena: din('900'), pimOznaka: 'S20' }],
    placanja: [{ naziv: 'Kartica (banka)', iznos: din('900') }],
    ocekivaniIznos: din('900'),
    ...p,
  });

const uplata = (kljuc: string, iznos: string) =>
  zahtev({
    kljucIdempotentnosti: kljuc,
    kanal: 'sajt',
    kasir: 'WEB KASA',
    stavke: [{ naziv: 'Avans kom', kolicina: parseKolicina('1'), cena: din(iznos), pimOznaka: 'S20' }],
    placanja: [{ naziv: 'Kartica (banka)', iznos: din(iznos) }],
    ocekivaniIznos: din(iznos),
  });

/** Pokušaj 1 istekne, dva „ne postoji“, pokušaj 2 izdat (t = 4 min). */
async function dvaPokusaja(o: Okruzenje) {
  await o.servis.izdaj(zahtev());
  o.sat.pomeri(MIN);
  await o.servis.proveriKodPU('k1');
  o.sat.pomeri(MIN);
  await o.servis.proveriKodPU('k1');
  await o.servis.obradiNaCekanju();
}

describe('nalaz 1: ključ prodaje ne vraća tiho tuđ sadržaj', () => {
  it('drugi sadržaj za istu porudžbinu bez `deo` → PRODAJA_ZAUZETA; sa `deo` je nov račun', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    expect(await greska(o.servis.izdaj(manja('k2')))).toBe('PRODAJA_ZAUZETA');
    expect(await greska(o.servis.izdaj(manja('k2')))).toBe('PRODAJA_ZAUZETA');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))).id).toBe(a.id); // isti sadržaj
    expect(pfr.svi()).toHaveLength(1);
    await o.servis.izdaj(manja('k4', { deo: 'dodatak' }));
    expect(pfr.svi()).toHaveLength(2);
  });

  it('posle storna ispravljen račun se izdaje na izričit zahtev; ponovljen nov zahtev ga vraća', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    await o.servis.storno(a.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'pogrešan ID kupca' });
    const ispravljen = { kupac: { buyerId: '10:123456789' } };
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2', ...ispravljen })))).toBe('PRODAJA_ZAUZETA');
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2', ...ispravljen, ponovnoIzdavanje: true }));
    expect(b.id).not.toBe(a.id);
    expect(b.stanje).toBe('FISCALIZED');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))).id).toBe(b.id);
    expect(pfr.svi('Normal/Sale')).toHaveLength(2);
  });

  it('delimična refundacija ne oslobađa prodaju, potpuna (iz dva dela) oslobađa', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    await o.servis.refundiraj(a.rezultat!.pfrBroj, { kljuc: 'r1', kupac: KUPAC, stavke: [{ stavka: 0, kolicina: parseKolicina('2') }] });
    expect(await greska(o.servis.izdaj(manja('k2')))).toBe('PRODAJA_ZAUZETA');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))).id).toBe(a.id);
    await o.servis.refundiraj(a.rezultat!.pfrBroj, { kljuc: 'r2', kupac: KUPAC });
    expect((await o.servis.izdaj(manja('k4'))).stanje).toBe('FISCALIZED');
    expect(pfr.svi('Normal/Sale')).toHaveLength(2);
  });

  it('avans kroz izdaj: druga uplata drugog iznosa je nov račun, ista vraća raniju', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(uplata('a1', '10000'), { vrsta: 'Advance' });
    const b = await o.servis.izdaj(uplata('a2', '5000'), { vrsta: 'Advance' });
    expect(b.id).not.toBe(a.id);
    expect((await o.servis.izdaj(uplata('a1-ponovo', '10000'), { vrsta: 'Advance' })).id).toBe(a.id);
    expect((await o.servis.izdaj(uplata('a2-ponovo', '5000'), { vrsta: 'Advance' })).id).toBe(b.id);
    expect(pfr.svi('Advance/Sale')).toHaveLength(2);
  });

  it('avans kroz izdaj: drugi iznos dok prva uplata nije razrešena → PRODAJA_ZAUZETA', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, () => ({ odgovor: 'timeout' }));
    await o.servis.izdaj(uplata('a1', '10000'), { vrsta: 'Advance' });
    expect(await greska(o.servis.izdaj(uplata('a2', '5000'), { vrsta: 'Advance' }))).toBe('PRODAJA_ZAUZETA');
    expect(pfr.svi()).toHaveLength(1);
  });
});

describe('nalaz 2: kasno potpisan raniji pokušaj', () => {
  it('naknadna provera posle 15 min nalazi račun prvog pokušaja: duplikat, alarm, bez drugog događaja', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 3 * MIN, odgovor: 'timeout' } : {}));
    await dvaPokusaja(o);
    o.sat.pomeri(14 * MINUT);
    await o.servis.naknadnaProvera();
    expect(await o.skladiste.sviZapisi()).toHaveLength(1); // prerano
    o.sat.pomeri(MINUT);
    await o.servis.naknadnaProvera();
    await sveUpisano(o, pfr.svi());
    const dup = (await o.skladiste.sviZapisi()).find((z) => z.kljuc !== 'k1')!;
    expect(dup.duplikatOd).toBe((await o.servis.zapis('k1'))!.id);
    expect(dup.razlozi.map((r) => r.kod)).toEqual(['duplikat_kod_pu']);
    expect(fiskalizovani(o)).toHaveLength(1);
    expect(alarmi(o, 'duplikat_kod_pu')).toHaveLength(1);
    await o.servis.naknadnaProvera();
    expect(await o.skladiste.sviZapisi()).toHaveLength(2);
  });

  it('pogrešno označen pre_slanja (jedan GET, pa novo slanje) i potpis tek posle 2 h: nalazi ga provera posle 24 h', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 120 * MINUT, odgovor: 'pre_slanja' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.obradiNaCekanju();
    o.sat.pomeri(16 * MINUT);
    await o.servis.naknadnaProvera();
    expect(await o.skladiste.sviZapisi()).toHaveLength(1);
    const getovi = o.http.zahtevi.length;
    await o.servis.naknadnaProvera(); // faza od 15 min se ne ponavlja
    expect(o.http.zahtevi).toHaveLength(getovi);
    o.sat.pomeri(24 * 60 * MINUT);
    await o.servis.naknadnaProvera();
    await sveUpisano(o, pfr.svi());
    expect(fiskalizovani(o)).toHaveLength(1);
  });

  it('stari zapis bez podataka o identitetu: „ne postoji“ ne dozvoljava novo slanje; nalaz se i dalje prihvata', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { odgovor: 'pre_slanja', potpisPosleMs: 3 * MIN } : {}));
    const a = await o.servis.izdaj(zahtev());
    const { pokusajiSlanja: _p, ...stari } = a;
    await o.skladiste.sacuvaj({ ...stari, verzija: a.verzija + 1 });
    o.sat.pomeri(MIN);
    await o.servis.obradiNaCekanju();
    const z = (await o.servis.zapis('k1'))!;
    expect([z.stanje, z.razlozi.map((r) => r.kod)]).toEqual(['RECONCILING', ['identitet_pfr_promenjen']]);
    expect(o.pozivi()).toHaveLength(1);
    o.sat.pomeri(15 * MINUT);
    expect((await o.servis.proveriKodPU('k1')).requestId).toBe(a.requestId);
    expect((await o.servis.zapis('k1'))!.stanje).toBe('FISCALIZED');
    await sveUpisano(o, pfr.svi());
  });

  it('otkazan, pa nov ključ: GET pre novog slanja nalazi kasni račun i upisuje ga', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 5 * MIN, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    expect((await o.servis.otkazi('k1')).stanje).toBe('OTKAZAN');
    o.sat.pomeri(5 * MIN);
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect([b.kljuc, b.stanje]).toEqual(['k1', 'FISCALIZED']);
    expect(o.pozivi()).toHaveLength(1);
    expect(fiskalizovani(o)).toHaveLength(1);
    await sveUpisano(o, pfr.svi());
  });

  it('otkazan sa kasnim računom: naknadna provera ga upisuje i bez novog zahteva', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 5 * MIN, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.otkazi('k1');
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera();
    expect((await o.servis.zapis('k1'))?.stanje).toBe('FISCALIZED');
    await sveUpisano(o, pfr.svi());
  });
});

describe('nalaz 2: kasni račun dok je zamena neizvesna', () => {
  it.each([
    ['zamena nije potpisana: gasi se pre ponovnog slanja, a kasni račun je račun prodaje', false],
    ['zamena je potpisana: kasni račun je duplikat', true],
  ])('%s', async (_, zamenaPotpisana) => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) =>
      i === 1
        ? { potpisPosleMs: 5 * MIN, odgovor: 'timeout' }
        : i === 2 ? { odgovor: 'timeout', ...(zamenaPotpisana ? {} : { potpisPosleMs: 10_000 * MIN }) } : {},
    );
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.otkazi('k1');
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })); // zamena, ishod neizvestan
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera();
    expect(await o.skladiste.sviZapisi()).toHaveLength(2); // čeka se ishod zamene
    await o.servis.proveriKodPU('k2');
    o.sat.pomeri(15 * MINUT);
    await o.servis.proveriKodPU('k2');
    await o.servis.obradiNaCekanju();
    await o.servis.naknadnaProvera();
    await sveUpisano(o, zamenaPotpisana ? pfr.svi() : pfr.svi().slice(0, 1));
    expect(fiskalizovani(o)).toHaveLength(1);
    const c = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }));
    expect([c.stanje, c.kljuc]).toEqual(['FISCALIZED', zamenaPotpisana ? 'k2' : 'k1']);
    expect(o.pozivi()).toHaveLength(2);
  });

  it('duplikat odbijenog zapisa ne blokira: nov ključ dobija nosioca prodaje', async () => {
    const o = await okruzenje();
    let potpisan = false;
    let post = 0;
    o.http.uvek((z) => {
      if (z.metod === 'POST') {
        return ++post === 1 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-2' }));
      }
      if (z.url.includes('/invoices/')) return json(200, potpisan ? odgovorIzdat() : 'null');
      return json(200, ODGOVOR_STATUS);
    });
    const a = await o.servis.izdaj(zahtev());
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })); // GET još kaže „ne postoji“
    potpisan = true;
    o.sat.pomeri(15 * MINUT);
    await o.servis.naknadnaProvera();
    const c = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }));
    expect([b.id === a.id, c.id]).toEqual([false, b.id]);
    expect(post).toBe(2);
    expect(fiskalizovani(o)).toHaveLength(1);
    await sveUpisano(o, ['AB12CD34-AB12CD34-1043', 'AB12CD34-AB12CD34-2']);
  });
});

describe('nalaz 3: ishod važi samo za tekući pokušaj', () => {
  /** POST 1 i POST 2 čekaju na signal; test bira šta vraćaju. */
  async function dvaUletu(prvi: () => ReturnType<typeof json>) {
    const o = await okruzenje();
    let pusti1!: () => void;
    let pusti2!: () => void;
    const p1 = new Promise<void>((r) => (pusti1 = r));
    const p2 = new Promise<void>((r) => (pusti2 = r));
    let post = 0;
    o.http.uvek(async (z) => {
      if (z.metod === 'POST') {
        post++;
        if (post === 1) {
          await p1;
          return prvi();
        }
        if (post === 2) await p2;
        return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${post}` }));
      }
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    const a = o.servis.izdaj(zahtev());
    await new Promise((r) => setTimeout(r, 5));
    const w = drugaInstanca(o);
    o.sat.pomeri(2 * MIN);
    await w.oporavi();
    o.sat.pomeri(MIN);
    await w.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await w.proveriKodPU('k1');
    const drugi = w.obradiNaCekanju();
    await new Promise((r) => setTimeout(r, 5));
    return { o, a, drugi, pusti1, pusti2, post: () => post };
  }

  it('kasni 422 pokušaja 1 ne obara SUBMITTING pokušaja 2', async () => {
    const t = await dvaUletu(() => json(422, {}));
    t.pusti1();
    expect((await t.a).stanje).toBe('SUBMITTING');
    t.pusti2();
    await t.drugi;
    const nov = await t.o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect([nov.kljuc, nov.stanje]).toEqual(['k1', 'FISCALIZED']);
    expect(t.post()).toBe(2);
    expect(await t.o.skladiste.sviZapisi()).toHaveLength(1);
    expect(fiskalizovani(t.o)).toHaveLength(1);
  });

  it('kasni „izdat“ pokušaja 1 se ne gubi: on je račun, a račun pokušaja 2 duplikat', async () => {
    const t = await dvaUletu(() => json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-1' })));
    t.pusti1();
    expect((await t.a).rezultat?.pfrBroj).toBe('AB12CD34-AB12CD34-1');
    t.pusti2();
    await t.drugi;
    await sveUpisano(t.o, ['AB12CD34-AB12CD34-1', 'AB12CD34-AB12CD34-2']);
    expect(fiskalizovani(t.o)).toHaveLength(1);
  });

  async function kasniPosleOtkazivanja(o: Okruzenje, zamena: boolean) {
    let pusti!: () => void;
    const p = new Promise<void>((r) => (pusti = r));
    let post = 0;
    o.http.uvek(async (z) => {
      if (z.metod === 'POST') {
        if (++post === 1) {
          await p;
          return json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-1' }));
        }
        return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${post}` }));
      }
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    const a = o.servis.izdaj(zahtev());
    await new Promise((r) => setTimeout(r, 5));
    const w = drugaInstanca(o);
    o.sat.pomeri(2 * MIN);
    await w.oporavi();
    o.sat.pomeri(MIN);
    await w.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await w.otkazi('k1');
    if (zamena) await w.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    pusti();
    await a;
  }

  it('kasni „izdat“ na OTKAZAN posle izdate zamene je duplikat bez događaja', async () => {
    const o = await okruzenje();
    await kasniPosleOtkazivanja(o, true);
    await sveUpisano(o, ['AB12CD34-AB12CD34-1', 'AB12CD34-AB12CD34-2']);
    expect(fiskalizovani(o).map((d) => d.pfrBroj)).toEqual(['AB12CD34-AB12CD34-2']);
    expect((await o.servis.zapis('k1'))?.stanje).toBe('OTKAZAN');
  });

  it('kasni „izdat“ na OTKAZAN bez zamene ostaje na zapisu, uz upozorenje i događaj', async () => {
    const o = await okruzenje();
    await kasniPosleOtkazivanja(o, false);
    const z = (await o.servis.zapis('k1'))!;
    expect([z.stanje, z.razlozi.map((r) => r.kod)]).toEqual(['FISCALIZED', ['duplikat_kod_pu']]);
    expect(fiskalizovani(o)).toHaveLength(1);
  });
});

describe('nalaz 4: refundacije avansa dele ključ i kad prodavnice nisu iste', () => {
  it('uvezen lanac: zatvaranje i povraćaj iz dve instance daju jednu refundaciju', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    await o.servis.uveziAvans({
      porudzbina: ORD,
      fiskalnoMestoId: 'salon-k1',
      pfrBroj: 'XX11YY22-XX11YY22-7',
      vreme: new Date('2026-12-10T10:00:00Z'),
      specifikacija: { 'Ђ': din('10000') },
      placanja: [{ vrsta: 2, iznos: din('10000') }],
      izvorniSistem: 'stari ESIR',
      kupac: KUPAC,
      kasir: 'Ana',
      ukupnoPorudzbine: din('30200'),
    });
    await Promise.allSettled([
      o.servis.zatvoriAvans(ORD, { zahtev: zahtev({ kljucIdempotentnosti: 'z1', kanal: 'sajt', kasir: 'WEB KASA' }), poslednji: true }),
      drugaInstanca(o).vratiAvans(ORD, { kljuc: 'v1', kupac: KUPAC }),
    ]);
    expect(pfr.svi('Advance/Refund')).toHaveLength(1);
  });

  it('avans sa sajta, zatvaranje u salonu: jedna refundacija', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    await o.servis.otvoriAvans({ kljuc: 'a1', prodavnica: 'web', kanal: 'sajt', porudzbina: ORD, vremeOdluke: D, kasir: 'WEB KASA',
      placanja: [{ naziv: 'Kartica (banka)', iznos: din('10000') }], iznos: din('10000'), oznakeStavki: ['S20'], ukupnoPorudzbine: din('30200') });
    await Promise.allSettled([
      o.servis.zatvoriAvans(ORD, { zahtev: zahtev({ kljucIdempotentnosti: 'z1', prodavnica: 'salon' }), poslednji: true }),
      drugaInstanca(o).vratiAvans(ORD, { kljuc: 'v1', kupac: KUPAC }),
    ]);
    expect(pfr.svi('Advance/Refund')).toHaveLength(1);
  });
});

describe('nalaz 5: zapis duplikata', () => {
  async function saDuplikatom(o: Okruzenje) {
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 5 * MIN, odgovor: 'timeout' } : i === 2 ? { odgovor: 'timeout' } : {}));
    await dvaPokusaja(o);
    o.sat.pomeri(5 * MIN);
    return pfr;
  }
  const duplikat = async (o: Okruzenje) => (await o.skladiste.sviZapisi()).find((z) => z.kljuc.includes(':duplikat:'))!;

  it('storno duplikata ne vraća robu na stanje', async () => {
    const o = await okruzenje();
    await saDuplikatom(o);
    const z = await o.servis.proveriKodPU('k1');
    const d = await duplikat(o);
    expect(d.duplikatOd).toBe(z.id);
    await o.servis.storno(d.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'duplikat' });
    expect(o.outbox.dogadjaji.find((x) => x.vrsta === 'storno.izvrsen')?.razduziZalihe).toBe(false);
    expect(fiskalizovani(o)).toHaveLength(1);
    // Storno duplikata ne oslobađa prodaju: original i dalje važi.
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).id).toBe(z.id);
  });

  it('pad odmah posle upisa duplikata: `dovrsen` je u istom upisu, oporavak ne objavljuje duplikat', async () => {
    const o = await okruzenje();
    await saDuplikatom(o);
    const sacuvaj = o.skladiste.sacuvaj.bind(o.skladiste);
    let pad = true;
    o.skladiste.sacuvaj = async (...a: Parameters<typeof sacuvaj>) => {
      await sacuvaj(...a);
      if (pad && a[0].kljuc.includes(':duplikat:')) {
        pad = false;
        throw new Error('pad procesa');
      }
    };
    await greska(o.servis.proveriKodPU('k1'));
    expect((await o.skladiste.tok((await duplikat(o)).id)).map((t) => t.dogadjaj)).toContain('dovrsen');
    await o.servis.proveriKodPU('k1');
    await o.servis.oporavi();
    expect(fiskalizovani(o)).toHaveLength(1);
  });
});

describe('nalaz 6: nađen račun koji se ne slaže', () => {
  /** Direktan odgovor se gubi, a GET vraća račun sa zadatom izmenom. */
  async function nadjenSa(izmena: Record<string, unknown>) {
    const o = await okruzenje();
    o.http.dodaj(() => new HttpGreska('posle_slanja', 'timeout', 't'));
    o.http.uvek((z) => (z.metod === 'GET' && z.url.includes('/invoices/') ? json(200, odgovorIzdat(izmena)) : json(200, ODGOVOR_STATUS)));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    return { o, z: await o.servis.proveriKodPU('k1') };
  }

  it('razlika samo u iznosu: prihvata se uz `neslaganje_iznosa`', async () => {
    const { o, z } = await nadjenSa({ totalAmount: 30200.01 });
    expect([z.stanje, z.razlozi.map((r) => r.kod)]).toEqual(['FISCALIZED', ['neslaganje_iznosa']]);
    expect(fiskalizovani(o)).toHaveLength(1);
  });

  const TUDJ_UID = { requestedBy: 'ZZ99ZZ99', signedBy: 'ZZ99ZZ99' };

  it('drugi UID: operater prihvata, odluka ostaje u dnevniku', async () => {
    const { o, z } = await nadjenSa(TUDJ_UID);
    expect(z.stanje).toBe('RECONCILING');
    expect(alarmi(o, 'tudji_racun')).toHaveLength(1);
    expect(await greska(o.servis.otkazi('k1'))).toBe('NEDOZVOLJENA_RADNJA');
    expect(await greska(o.servis.prihvati('k1', { ...OPERATER, pfrBroj: 'NEKI-DRUGI' }))).toBe('NEPOZNAT_RACUN');
    expect(await greska(o.servis.prihvati('k1', { operater: ' ', razlog: '', pfrBroj: 'x' }))).toBe('NEDOZVOLJENA_RADNJA');
    const u = await o.servis.prihvati('k1', { ...OPERATER, pfrBroj: 'AB12CD34-AB12CD34-1043' });
    expect(u.stanje).toBe('FISCALIZED');
    expect(u.odluka).toMatchObject({ vrsta: 'prihvaceno', operater: 'ana' });
    expect((await o.skladiste.tok(u.id)).find((t) => t.dogadjaj === 'operater_prihvatio')?.detalj).toContain('ana');
    expect(fiskalizovani(o)).toHaveLength(1);
  });

  it('druga ekstenzija: operater odbacuje, prodaja je slobodna za nov ključ', async () => {
    const { o } = await nadjenSa({ invoiceCounter: '7/7ПР', invoiceCounterExtension: 'ПР' });
    const u = await o.servis.odbaci('k1', OPERATER);
    expect(u.stanje).toBe('OTKAZAN');
    expect((await o.skladiste.tok(u.id)).find((t) => t.dogadjaj === 'operater_odbacio')?.detalj).toContain('ana');
    const getovi = o.http.zahtevi.filter((x) => x.url.includes('/invoices/')).length;
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect(b.id).not.toBe(u.id);
    expect(o.pozivi()).toHaveLength(2);
    expect(o.http.zahtevi.filter((x) => x.url.includes('/invoices/') && x.metod === 'GET')).toHaveLength(getovi);
  });
});

describe('nalaz 7: 401/403, a račun ipak potpisan', () => {
  function potpisPa403(o: Okruzenje, get: () => ReturnType<typeof json>) {
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return get();
      return json(200, ODGOVOR_STATUS);
    });
  }

  it('nov ključ: GET nalazi račun, upisuje ga i objavljuje; nema drugog slanja', async () => {
    const o = await okruzenje();
    potpisPa403(o, () => json(200, odgovorIzdat()));
    const a = await o.servis.izdaj(zahtev());
    expect(a.stanje).toBe('REJECTED');
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    const c = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }));
    expect([b.id, b.stanje, c.id]).toEqual([a.id, 'FISCALIZED', a.id]);
    expect((await o.skladiste.poPfrBroju('AB12CD34-AB12CD34-1043'))?.id).toBe(a.id);
    expect(o.pozivi()).toHaveLength(1);
    expect(fiskalizovani(o)).toHaveLength(1);
  });

  it('nejasan GET: nov ključ dobija PRODAJA_ZAUZETA (409), ne odbijen zapis', async () => {
    const o = await okruzenje();
    potpisPa403(o, () => json(500, {}));
    await o.servis.izdaj(zahtev());
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect(o.pozivi()).toHaveLength(1);
  });
});

describe('nalaz 10: GET samo pod istim identitetom (UID, URL, sertifikat)', () => {
  const izmene: [string, (o: Okruzenje, tajne: MemorijskeTajne) => () => void][] = [
    ['JID', (o) => promeni(o, { jid: 'NOVIJID1' })],
    ['vpfrUrl', (o) => promeni(o, { vpfrUrl: 'https://drugi.test.invalid' })],
    ['sertifikat', (_o, t) => {
      t.postavi(MESTO.sertifikatRef, { pfx: new Uint8Array([9, 9]), lozinka: LOZINKA, pak: PAK });
      return () => t.postavi(MESTO.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
    }],
  ];
  function promeni(o: Okruzenje, p: Record<string, string>): () => void {
    const staro = o.pod.mesta;
    o.pod.mesta = staro.map((m) => ({ ...m, ...p }));
    return () => (o.pod.mesta = staro);
  }
  async function sa(opcije: Parameters<typeof lazniVpfr>[1]) {
    const o = await okruzenje();
    const tajne = new MemorijskeTajne().postavi(MESTO.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
    const emost = new TaxCoreProvider({ skladiste: o.skladiste, http: o.http, tajne, log: o.log, sat: o.sat });
    const pfr = lazniVpfr(o, opcije);
    return { o, tajne, pfr, servis: drugaInstanca(o, { emost }) };
  }

  it.each(izmene.slice(0, 2))('promenjen %s: raniji pokušaj se proverava pod identitetom kojim je poslat', async (_, izmeni) => {
    const { o, tajne, servis } = await sa((i) => (i === 1 ? { odgovor: 'timeout' } : {}));
    await servis.izdaj(zahtev());
    izmeni(o, tajne);
    o.sat.pomeri(MIN);
    await servis.proveriKodPU('k1');
    expect((await servis.zapis('k1'))?.stanje).toBe('FISCALIZED');
    const get = o.http.zahtevi.filter((z) => z.url.includes('/invoices/')).at(-1)!;
    expect(new URL(get.url).host).toBe(new URL(MESTO.vpfrUrl!).host);
    expect(o.pozivi()).toHaveLength(1);
  });

  it('sertifikat prepisan pod istom referencom: nema GET-a ni ponovnog slanja; posle vraćanja se razrešava', async () => {
    const { o, tajne, servis } = await sa((i) => (i === 1 ? { odgovor: 'timeout' } : {}));
    await servis.izdaj(zahtev());
    const vrati = izmene[2]![1](o, tajne);
    const pre = o.http.zahtevi.length;
    o.sat.pomeri(MIN);
    await servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    const z = await servis.proveriKodPU('k1');
    expect([z.stanje, z.razlozi.map((r) => r.kod).includes('identitet_pfr_promenjen')]).toEqual(['RECONCILING', true]);
    expect(o.http.zahtevi).toHaveLength(pre);
    vrati();
    expect((await servis.proveriKodPU('k1')).stanje).toBe('FISCALIZED');
    expect(o.pozivi()).toHaveLength(1);
  });

  it('slanje koje sigurno nije stiglo ne koči ponavljanje posle zamene sertifikata', async () => {
    const { o, tajne, servis } = await sa(() => ({}));
    o.http.dodaj(() => new HttpGreska('pre_slanja', 'mreza', 'uid se ne poklapa'));
    await servis.izdaj(zahtev());
    tajne.postavi(MESTO.sertifikatRef, { pfx: new Uint8Array([9, 9]), lozinka: LOZINKA, pak: PAK });
    o.sat.pomeri(MIN);
    await servis.obradiNaCekanju();
    expect((await servis.zapis('k1'))?.stanje).toBe('FISCALIZED');
  });
});

describe('ostalo: memorijsko skladište poštuje ugovor porta', () => {
  it('poKljucu vraća samo zapis sa tim ključem, ne i zapis iz rezervacije', async () => {
    const o = await okruzenje();
    lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    await o.skladiste.rezervisiKljuc('drugi', 'h', a.id);
    expect(await o.skladiste.poKljucu('drugi')).toBeUndefined();
    expect((await o.skladiste.poKljucu('k1'))?.id).toBe(a.id);
  });
});
