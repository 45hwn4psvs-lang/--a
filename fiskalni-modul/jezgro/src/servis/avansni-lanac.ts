import type { AvansniLanac, DokumentLanca, StanjeLanca } from '../domen/avans.js';
import { FiskalnaGreska } from '../domen/greske.js';
import { JEDAN_KOMAD } from '../domen/kolicina.js';
import { izBigInt, NULA, type Para } from '../domen/novac.js';
import { PIM_OZNAKE, type PimOznaka, type Placanje, type PoreskaStopa, type VrstaRacuna, type Transakcija } from '../domen/tipovi.js';
import type { Kupac } from '../domen/zahtev.js';
import type { TabelaPimUPU } from '../mapiranje/poreske-oznake.js';
import { poreziPoOznaci, type PripremljenRacun, type Referenca } from '../racun/sastavljanje.js';

export type PoOznaci = Record<string, Para>;

export interface PresekLanca {
  uplaceno: PoOznaci;
  zatvoreno: PoOznaci;
  vraceno: PoOznaci;
  preostalo: PoOznaci;
  ukupnoUplaceno: Para;
  ukupnoPreostalo: Para;
  stanje: StanjeLanca;
}

const zbir = (m: PoOznaci): Para => izBigInt(Object.values(m).reduce((z, v) => z + BigInt(v), 0n));

function dodaj(m: PoOznaci, o: PoOznaci): void {
  for (const [k, v] of Object.entries(o)) m[k] = izBigInt(BigInt(m[k] ?? 0) + BigInt(v));
}

/** Stanje lanca iz dokumenata: uplaćeno, zatvoreno konačnim, vraćeno kupcu, preostalo po oznaci. */
export function stanjeLanca(l: AvansniLanac): PresekLanca {
  const uplaceno: PoOznaci = {};
  const zatvoreno: PoOznaci = {};
  const vraceno: PoOznaci = {};
  for (const d of l.dokumenti) {
    if (d.vrsta === 'uplata' || d.vrsta === 'uvoz') dodaj(uplaceno, d.poOznaci);
    else if (d.vrsta === 'zatvaranje') dodaj(zatvoreno, d.poOznaci);
    else if (d.vrsta === 'povracaj') dodaj(vraceno, d.poOznaci);
  }
  const preostalo: PoOznaci = {};
  for (const k of Object.keys(uplaceno)) {
    preostalo[k] = izBigInt(BigInt(uplaceno[k] ?? 0) - BigInt(zatvoreno[k] ?? 0) - BigInt(vraceno[k] ?? 0));
  }
  const ukupnoUplaceno = zbir(uplaceno);
  const ukupnoPreostalo = zbir(preostalo);
  const potroseno = zbir(zatvoreno) + zbir(vraceno);
  const stanje: StanjeLanca =
    ukupnoUplaceno > 0 && ukupnoPreostalo === 0 ? 'zatvoren' : potroseno > 0 ? 'delimicno_zatvoren' : 'otvoren';
  return { uplaceno, zatvoreno, vraceno, preostalo, ukupnoUplaceno, ukupnoPreostalo, stanje };
}

/** Starost lanca u danima od prve uplate (za ekran nezatvorenih avansa). */
export function starostDana(l: AvansniLanac, sad: Date): number | undefined {
  const prva = l.dokumenti.filter((d) => d.vrsta === 'uplata' || d.vrsta === 'uvoz').map((d) => d.vreme.getTime());
  if (!prva.length) return undefined;
  return Math.floor((sad.getTime() - Math.min(...prva)) / 86_400_000);
}

export interface ZbiroviAvansa {
  uplaceno: Para;
  zatvoreno: Para;
  vraceno: Para;
}

/** Zbirovi po periodu [od, do) po vremenu dokumenata (pokazatelji avansa). */
export function zbiroviAvansa(lanci: AvansniLanac[], od: Date, do_: Date): ZbiroviAvansa {
  let u = 0n;
  let z = 0n;
  let v = 0n;
  for (const l of lanci) {
    for (const d of l.dokumenti) {
      const t = d.vreme.getTime();
      if (t < od.getTime() || t >= do_.getTime()) continue;
      const iznos = BigInt(zbir(d.poOznaci));
      if (d.vrsta === 'uplata' || d.vrsta === 'uvoz') u += iznos;
      else if (d.vrsta === 'zatvaranje') z += iznos;
      else if (d.vrsta === 'povracaj') v += iznos;
    }
  }
  return { uplaceno: izBigInt(u), zatvoreno: izBigInt(z), vraceno: izBigInt(v) };
}

/** Poslednja uplata (ili uvezeni avans): na nju upućuje refundacija avansa. TODO(sandbox): na koju uplatu. */
export function poslednjaUplata(l: AvansniLanac): DokumentLanca {
  const u = l.dokumenti.filter((d) => d.vrsta === 'uplata' || d.vrsta === 'uvoz').sort((a, b) => a.vreme.getTime() - b.vreme.getTime());
  const p = u.at(-1);
  if (!p) throw new FiskalnaGreska('NEPOZNAT_LANAC', `Lanac ${l.id} nema uplatu.`);
  return p;
}

/**
 * Plaćanja za refundaciju avansa: iz načina kojima je avans plaćen, umanjeno za ono što je već
 * refundirano, redom kojim su se načini pojavili. TODO(pravno): da li je ovo ispravan način.
 */
export function placanjaZaRefundaciju(l: AvansniLanac, iznos: Para): Placanje[] {
  const dostupno = new Map<number, bigint>();
  for (const d of l.dokumenti) {
    const znak = d.vrsta === 'uplata' || d.vrsta === 'uvoz' ? 1n : d.vrsta === 'zatvaranje' || d.vrsta === 'povracaj' ? -1n : 0n;
    for (const p of d.placanja) dostupno.set(p.vrsta, (dostupno.get(p.vrsta) ?? 0n) + znak * BigInt(p.iznos));
  }
  let ostalo = BigInt(iznos);
  const rez: Placanje[] = [];
  for (const [vrsta, d] of dostupno) {
    if (ostalo <= 0n) break;
    if (d <= 0n) continue;
    const uzmi = d < ostalo ? d : ostalo;
    rez.push({ vrsta, iznos: izBigInt(uzmi) });
    ostalo -= uzmi;
  }
  if (ostalo > 0n) throw new FiskalnaGreska('PLACANJE_NEJASNO', 'Avans nije plaćen dovoljno da bi se refundirao ovaj iznos.');
  return rez;
}

/** Stope po oznaci iz dokumenata lanca (poslednja važi). */
export function stopeLanca(l: AvansniLanac): Record<string, number> {
  const s: Record<string, number> = {};
  for (const d of l.dokumenti) Object.assign(s, d.stope);
  return s;
}

/**
 * Šifra avansnog artikla po PDV kategoriji (PU): 10 opšta stopa, 11 posebna, 12 oslobođeno, 13 van PDV-a.
 * TODO(pravno): Z i E se vode kao oslobođeno (12), OE kao „nije predmet PDV-a“ (13).
 */
const SIFRA_AVANSA: Record<PimOznaka, string> = { S20: '10', S10: '11', Z: '12', E: '12', OE: '13' };

// PFR sam dopisuje oznaku uz naziv u žurnalu („10: Аванс (Ђ)“). Ako je i mi pošaljemo, ispadne dvaput (sandbox 2026-12-25).
export const nazivAvansa = (kategorija: PimOznaka): string => `${SIFRA_AVANSA[kategorija]}: Аванс`;

/**
 * Naziv reda avansa za poresku oznaku PU, po tabeli PIM → PU mesta (ne po stopi: stope se menjaju). Oznaka na
 * koju vodi i OE je „van PDV-a“ (13; tako je i kod obveznika van sistema PDV-a, kome sve vodi na nju). Inače
 * sve kategorije sa istom oznakom moraju imati istu šifru. Bez veze u tabeli nema podrazumevane šifre.
 */
export function nazivAvansaZaOznaku(oznaka: string, pim: TabelaPimUPU): string {
  const kategorije = PIM_OZNAKE.filter((k) => pim[k] === oznaka);
  const [prva] = kategorije;
  if (!prva) {
    throw new FiskalnaGreska('NEISPRAVNO_PODESAVANJE', `Oznaka ${oznaka} nije povezana ni sa jednom PIM oznakom; naziv avansa se ne može odrediti.`);
  }
  if (kategorije.includes('OE')) return nazivAvansa('OE');
  if (new Set(kategorije.map((k) => SIFRA_AVANSA[k])).size > 1) {
    throw new FiskalnaGreska(
      'NEISPRAVNO_PODESAVANJE',
      `Na oznaku ${oznaka} vode kategorije ${kategorije.join(', ')} sa različitim šiframa avansa; ispravite tabelu poreskih oznaka.`,
    );
  }
  return nazivAvansa(prva);
}

/** Nazivi redova po oznaci iz dokumenata lanca. */
export function naziviLanca(l: AvansniLanac): Record<string, string> {
  const n: Record<string, string> = {};
  for (const d of l.dokumenti) if (d.vrsta === 'uplata') Object.assign(n, d.nazivi);
  return n;
}

/** Advance Refund / Advance Sale sastavljen direktno iz iznosa po oznaci. */
export function racunAvansa(o: {
  transakcija: Transakcija;
  poOznaci: PoOznaci;
  stope: Record<string, number>;
  placanja: Placanje[];
  kasir: string;
  kupac?: Kupac;
  referenca?: Referenca;
  napomena?: string;
  nazivi?: Record<string, string>;
  /** Tabela PIM → PU mesta lanca: za oznake bez sačuvanog naziva. */
  pim: TabelaPimUPU;
}): PripremljenRacun {
  const oznake = Object.keys(o.poOznaci).filter((k) => (o.poOznaci[k] ?? NULA) > 0).sort();
  const stavke = oznake.map((oz) => {
    const iznos = o.poOznaci[oz] ?? NULA;
    const naziv = o.nazivi?.[oz] ?? nazivAvansaZaOznaku(oz, o.pim);
    return { naziv, kolicina: JEDAN_KOMAD, cena: iznos, ukupno: iznos, oznake: [oz] };
  });
  const zaPorez = stavke.map((s) => {
    const oz = s.oznake[0] ?? '';
    const stopa = o.stope[oz];
    if (stopa === undefined) throw new FiskalnaGreska('NEISPRAVNO_PODESAVANJE', `Nema stope za oznaku ${oz}.`);
    const ps: PoreskaStopa = { oznaka: oz, stopa, naziv: '', kategorija: '', vaziOd: new Date(0) };
    return { ukupno: s.ukupno, stopa: ps };
  });
  const vrsta: VrstaRacuna = 'Advance';
  return {
    vrsta,
    transakcija: o.transakcija,
    stavke,
    placanja: o.placanja,
    ukupno: izBigInt(stavke.reduce((z, s) => z + BigInt(s.ukupno), 0n)),
    porezi: poreziPoOznaci(zaPorez),
    kasir: o.kasir,
    ...(o.kupac ? { kupac: o.kupac } : {}),
    ...(o.referenca ? { referenca: o.referenca } : {}),
    ...(o.napomena ? { napomena: o.napomena } : {}),
  };
}

/** Bruto po oznaci iz pripremljenog računa. */
export function poOznaciIzRacuna(r: PripremljenRacun): PoOznaci {
  const m: PoOznaci = {};
  for (const s of r.stavke) dodaj(m, { [s.oznake[0] ?? '']: s.ukupno });
  return m;
}

export function dokumentIzZapisa(
  vrsta: DokumentLanca['vrsta'],
  zapisId: string,
  r: PripremljenRacun,
  pfrBroj: string,
  vreme: Date,
): DokumentLanca {
  return {
    zapisId,
    vrsta,
    pfrBroj,
    vreme,
    poOznaci: poOznaciIzRacuna(r),
    placanja: r.placanja,
    stope: Object.fromEntries(r.porezi.map((p) => [p.oznaka, p.stopa])),
    nazivi: Object.fromEntries(r.stavke.map((s) => [s.oznake[0] ?? '', s.naziv])),
  };
}
