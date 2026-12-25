// Lista računa u bazi: isti rezultat kao pravila jezgra u memoriji, straničenje po ključu i zbir.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  odgovaraFilteru,
  para,
  VrstaPlacanja,
  zbirRacuna,
  type FilterRacuna,
  type StanjeObrade,
  type ZapisRacuna,
} from '@e-most/fiskalno-jezgro';
import { Db } from '../src/db/db.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import { APP_URL, napraviTenanta, type Tenant } from './support/helpers.js';

let db: Db;
let t: Tenant;
let skladiste: PgSkladiste;
let zapisi: ZapisRacuna[];

const POCETAK = Date.UTC(2026, 0, 1);
const BAZA_ID = `${Date.now()}`;
const STANJA: StanjeObrade[] = ['FISCALIZED', 'FISCALIZED', 'FISCALIZED', 'REJECTED', 'NOT_FISCALIZED', 'RECONCILING', 'ZA_PREGLED', 'OTKAZAN'];
const KASIRI = ['Јована Ђурић', 'Šime Žarković', 'Đorđe', 'Mila'];
const VRSTE = ['Normal', 'Normal', 'Normal', 'Copy', 'Proforma', 'Training', 'Advance'] as const;

function zapis(i: number): ZapisRacuna {
  const stanje = STANJA[i % STANJA.length]!;
  const ukupno = para(100 + i * 137);
  // Po dva zapisa u istom trenutku: redosled tada određuje id.
  const vreme = new Date(POCETAK + Math.floor(i / 2) * 3_600_000);
  const transakcija = i % 11 === 0 ? ('Refund' as const) : ('Sale' as const);
  const z: ZapisRacuna = {
    id: `${BAZA_ID}${String(i).padStart(3, '0')}`,
    organizationId: t.org,
    kljuc: `${t.org}:lista-${i}`,
    hesTela: 'h',
    requestId: `${i}`,
    provajder: 'emost',
    vrsta: VRSTE[i % VRSTE.length]!,
    transakcija,
    prodavnica: i % 5 === 0 ? t.produkcijaMesto : t.sandboxMesto,
    fiskalnoMestoId: i % 5 === 0 ? t.produkcijaMesto : t.sandboxMesto,
    kanal: i % 3 === 0 ? 'pos' : 'rucno',
    porudzbina: `WEB-${1000 + i}`,
    kasir: KASIRI[i % KASIRI.length]!,
    stanje,
    razlozi: [],
    pokusaji: 1,
    ukupno,
    potpis: 'v-pfr',
    pripremljen: {
      vrsta: 'Normal',
      transakcija,
      stavke: [],
      placanja: [{ vrsta: i % 2 ? VrstaPlacanja.Card : VrstaPlacanja.Cash, iznos: ukupno }],
      ukupno,
      ...(i % 7 === 0 ? { kupac: { buyerId: `10:1234567${i}` } } : {}),
    } as unknown as NonNullable<ZapisRacuna['pripremljen']>,
    kreiran: vreme,
    azuriran: vreme,
    verzija: 1,
  };
  if (i % 9 === 0) z.lokacija = 'Magacin Čačak';
  if (stanje === 'FISCALIZED') {
    z.rezultat = { pfrBroj: `AB12CD34-AB12CD34-${i}`, brojac: `${i}/${i}ПП`, sdcDateTime: new Date(vreme.getTime() + 5_000), ukupno, porezi: [], verificationUrl: 'https://x.invalid', journal: 'j' };
  }
  return z;
}

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 5 });
  t = await napraviTenanta(db, 'lista');
  skladiste = new PgSkladiste(db, t.org, 'sandbox');
  const svi = Array.from({ length: 90 }, (_, i) => zapis(i));
  for (const z of svi) await new PgSkladiste(db, t.org).sacuvaj(z);
  zapisi = svi.filter((z) => z.prodavnica === t.sandboxMesto);
});

afterAll(async () => {
  await db.zatvori();
});

const vreme = (z: ZapisRacuna) => (z.rezultat?.sdcDateTime ?? z.kreiran).getTime();
const ocekivano = (f: FilterRacuna) => zapisi.filter((z) => odgovaraFilteru(z, f)).sort((a, b) => vreme(b) - vreme(a) || b.id.localeCompare(a.id));

const FILTERI: [string, FilterRacuna][] = [
  ['bez filtera', {}],
  ['period', { od: new Date(POCETAK + 3 * 3_600_000 + 5_000), do: new Date(POCETAK + 20 * 3_600_000) }],
  ['kanal i status', { kanal: ['pos'], status: ['izdat'] }],
  ['više statusa', { status: ['u_obradi', 'ishod_nepoznat', 'za_pregled'] }],
  ['kasir', { kasir: ['Đorđe'] }],
  ['vrsta i transakcija', { vrsta: ['Normal', 'Advance'], transakcija: ['Refund'] }],
  ['plaćanje', { placanje: [VrstaPlacanja.Cash] }],
  ['iznos', { iznosOd: para(1_000), iznosDo: para(5_000) }],
  ['lokacija', { lokacija: ['Magacin Čačak'] }],
  ['tekst: ćirilica bez obzira na veličinu', { tekst: 'јована ђУРИЋ' }],
  ['tekst: bez kvačica', { tekst: 'sime zarkovic' }],
  ['tekst: dj', { tekst: 'DJORDJE' }],
  ['tekst: porudžbina', { tekst: 'web-103' }],
  ['tekst: PFR broj', { tekst: 'ab12cd34-ab12cd34-8' }],
  ['tekst: kupac', { tekst: '10:1234567' }],
  ['tekst: iznos sa zarezom', { tekst: '14,70' }],
  ['tekst: iznos sa tačkom', { tekst: '.70' }],
  ['ništa', { tekst: 'nema-toga' }],
];

describe('lista računa u bazi', () => {
  it.each(FILTERI)('%s: isto što i pravila jezgra, sa zbirom', async (_ime, f) => {
    const r = await skladiste.pretrazi(f, { od: 0, broj: 1_000 });
    const ocek = ocekivano(f);
    expect(r.zapisi.map((z) => z.id)).toEqual(ocek.map((z) => z.id));
    expect(r.ukupno).toBe(ocek.length);
    expect(r.sledeca).toBeUndefined();
    expect(await skladiste.zbir(f)).toEqual(zbirRacuna(ocek));
  });

  it('straničenje po ključu daje sve tačno jednom; od preskače', async () => {
    const svi = ocekivano({}).map((z) => z.id);
    const vidjeni: string[] = [];
    let posle: string | undefined;
    do {
      const r = await skladiste.pretrazi({}, { od: 0, broj: 7, bezUkupno: true, ...(posle ? { posle } : {}) });
      vidjeni.push(...r.zapisi.map((z) => z.id));
      posle = r.sledeca;
    } while (posle);
    expect(vidjeni).toEqual(svi);
    expect((await skladiste.pretrazi({}, { od: 3, broj: 4 })).zapisi.map((z) => z.id)).toEqual(svi.slice(3, 7));
  });
});
