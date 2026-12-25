import type { EmostMesto } from '../domen/fiskalno-mesto.js';
import { FiskalnaGreska } from '../domen/greske.js';
import { jeCeoBroj, kolicina, pomnozi, type Kolicina } from '../domen/kolicina.js';
import { izBigInt, oduzmi, podeliZaokruzi, type Para } from '../domen/novac.js';
import { VrstaPlacanja } from '../domen/tipovi.js';
import type {
  Placanje,
  PorezPoOznaci,
  PoreskaStopa,
  PoreskeStope,
  RazlogZaPregled,
  Transakcija,
  VrstaRacuna,
} from '../domen/tipovi.js';
import type { Kupac, ZahtevZaRacun } from '../domen/zahtev.js';
import { mapirajOznaku, type TabelaPimUPU } from '../mapiranje/poreske-oznake.js';
import { mapirajPlacanja, zbirPlacanja, type RezimPlacanja, type TabelaPlacanja } from '../mapiranje/placanja.js';
import { proveriKupca } from './kupac.js';
import { rasporediPopust } from './popust.js';
import { proveriDoPare } from './provera-iznosa.js';

export interface Tabele {
  pim: TabelaPimUPU;
  placanja: TabelaPlacanja;
  rezim: RezimPlacanja;
}

export interface PripremljenaStavka {
  naziv: string;
  sifra?: string;
  gtin?: string;
  kolicina: Kolicina;
  /** Jedinična cena posle popusta. */
  cena: Para;
  ukupno: Para;
  oznake: string[];
}

export interface Referenca {
  pfrBroj: string;
  vreme: Date;
}

/** TaxCore-neutralan račun spreman za PFR. */
export interface PripremljenRacun {
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  stavke: PripremljenaStavka[];
  placanja: Placanje[];
  ukupno: Para;
  porezi: PorezPoOznaci[];
  kasir: string;
  kupac?: Kupac;
  referenca?: Referenca;
  napomena?: string;
  posTime?: Date;
  /** Konačni račun posle avansa; ne šalje se PFR-u (PU: podatak koji dodaje ESIR pri štampi). */
  avans?: PlacenoAvansom;
}

export interface PlacenoAvansom {
  /** „Плаћено авансом“: iznos refundiranog avansa koji pokriva ovaj račun. */
  placeno: Para;
  /** „ПДВ на аванс“: porez sa Avans Refundacije. */
  pdv: Para;
  /** Načini kojima je taj avans bio plaćen (za kasniju refundaciju konačnog). */
  placanja: Placanje[];
}

export interface OpcijeSastavljanja {
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  referenca?: Referenca;
  /** Plaćanja zahteva tada pokrivaju samo ostatak: plaćanja + avans = ukupno. */
  avans?: PlacenoAvansom;
  /** Samo probno sastavljanje konačnog, dok iznos avansa još nije poznat. */
  bezProverePlacanja?: boolean;
}

export type RezultatSastavljanja = { ok: true; racun: PripremljenRacun } | { ok: false; razlozi: RazlogZaPregled[] };

/** Refundacija i kopija bez reference na original se ne sastavljaju. */
export function zahtevajReferencu(vrsta: VrstaRacuna, transakcija: Transakcija, referenca: Referenca | undefined): void {
  if (!referenca && (transakcija === 'Refund' || vrsta === 'Copy')) {
    throw new FiskalnaGreska('BEZ_REFERENCE', 'Refundacija i kopija moraju da upućuju na originalni račun.');
  }
}

/** Porez sadržan u bruto iznosu: bruto × stopa / (100% + stopa), half-up. */
export function porezIzBruto(bruto: Para, stopa: number): Para {
  return izBigInt(podeliZaokruzi(BigInt(bruto) * BigInt(stopa), 10000n + BigInt(stopa)));
}

/**
 * Porez po oznaci kao što ga računa V-PFR (sandbox 2026-12-25, 22 računa, dokazi E-09):
 * po stavci porez = ukupno × stopa / (100% + stopa) zaokružen na 4 decimale (half-up),
 * zbir po oznaci, pa zaokruženje na 2 decimale. `taxItems.amount` u odgovoru PFR-a ima 4 decimale.
 * Primer: 1490 + 1490 + 350 po 19 % → 531,6808; 2 × 1490 + 350 → 531,6807; 50,00 po 11 % → 4,9550 → 4,96.
 */
export function poreziPoOznaci(stavke: { ukupno: Para; stopa: PoreskaStopa }[]): PorezPoOznaci[] {
  const grupe = new Map<string, { stopa: number; bruto: bigint; porez4: bigint }>();
  for (const s of stavke) {
    const g = grupe.get(s.stopa.oznaka) ?? { stopa: s.stopa.stopa, bruto: 0n, porez4: 0n };
    g.bruto += BigInt(s.ukupno);
    // pare × 100 = jedinice od 0,0001 dinara
    g.porez4 += podeliZaokruzi(BigInt(s.ukupno) * 100n * BigInt(s.stopa.stopa), 10000n + BigInt(s.stopa.stopa));
    grupe.set(s.stopa.oznaka, g);
  }
  return [...grupe.entries()].map(([oznaka, g]) => {
    const bruto = izBigInt(g.bruto);
    const porez = izBigInt(podeliZaokruzi(g.porez4, 100n));
    return { oznaka, stopa: g.stopa, osnovica: oduzmi(bruto, porez), porez };
  });
}

/**
 * Raspodela posle popusta: jedinična cena mora dati tačno novi iznos.
 * Ako ne može, cela količina n se deli na (n−1) i 1 komad; razlomljena količina → null.
 */
function stavkePoslePopusta(
  osnova: Omit<PripremljenaStavka, 'kolicina' | 'cena' | 'ukupno'>,
  k: Kolicina,
  noviIznos: Para,
): PripremljenaStavka[] | null {
  if (k <= 0) return null;
  const pokusaj = izBigInt(podeliZaokruzi(BigInt(noviIznos) * 1000n, BigInt(k)));
  if (pomnozi(k, pokusaj) === noviIznos) return [{ ...osnova, kolicina: k, cena: pokusaj, ukupno: noviIznos }];
  if (!jeCeoBroj(k)) return null;
  const n = BigInt(k / 1000);
  const p1 = BigInt(noviIznos) / n;
  const p2 = BigInt(noviIznos) - (n - 1n) * p1;
  if (p1 < 0n || p2 < 0n) return null;
  const k1 = kolicina(Number(n - 1n) * 1000);
  return [
    { ...osnova, kolicina: k1, cena: izBigInt(p1), ukupno: izBigInt((n - 1n) * p1) },
    { ...osnova, kolicina: kolicina(1000), cena: izBigInt(p2), ukupno: izBigInt(p2) },
  ];
}

/** Kad avans pokriva ceo račun, PFR dobija jedno plaćanje od 0 (TODO(sandbox): potvrditi). */
function placanjaOstatka(placanja: Placanje[], avans: PlacenoAvansom): Placanje[] {
  const ostatak = placanja.filter((p) => p.iznos !== 0);
  if (ostatak.length) return ostatak;
  return [{ vrsta: avans.placanja[0]?.vrsta ?? VrstaPlacanja.Other, iznos: izBigInt(0n) }];
}

export function sastaviRacun(
  zahtev: ZahtevZaRacun,
  mesto: EmostMesto,
  stope: PoreskeStope,
  tabele: Tabele,
  opcije: OpcijeSastavljanja,
): RezultatSastavljanja {
  zahtevajReferencu(opcije.vrsta, opcije.transakcija, opcije.referenca);
  const razlozi: RazlogZaPregled[] = [];

  const sastavljene: { stavka: PripremljenaStavka; stopa: PoreskaStopa }[] = [];
  const mapirane: { s: (typeof zahtev.stavke)[number]; stopa: PoreskaStopa; ukupno: Para }[] = [];
  for (const s of zahtev.stavke) {
    const o = mapirajOznaku(s.naziv, s.pimOznaka, s.osnovOslobodjenja, tabele.pim, stope, zahtev.vremeOdluke);
    if (!o.ok) {
      razlozi.push(o.razlog);
      continue;
    }
    mapirane.push({ s, stopa: o.stopa, ukupno: pomnozi(s.kolicina, s.cena) });
  }

  const pl = mapirajPlacanja(zahtev.placanja, tabele.placanja, tabele.rezim);
  if (!pl.ok) razlozi.push(...pl.razlozi);

  // Neispravan ID kupca je greška pozivaoca (NEISPRAVAN_KUPAC), ne razlog za pregled.
  const kupac: Kupac | undefined = zahtev.kupac ? proveriKupca(zahtev.kupac) : undefined;
  if (razlozi.length) return { ok: false, razlozi };

  const popusti = (() => {
    try {
      return rasporediPopust(mapirane.map((m) => m.ukupno), zahtev.popust ?? izBigInt(0n));
    } catch (e) {
      razlozi.push({ kod: 'neslaganje_iznosa', detalj: e instanceof Error ? e.message : 'Popust nije ispravan.' });
      return null;
    }
  })();
  if (!popusti) return { ok: false, razlozi };

  mapirane.forEach((m, i) => {
    const novi = oduzmi(m.ukupno, popusti[i] ?? izBigInt(0n));
    const osnova = {
      naziv: m.s.naziv,
      oznake: [m.stopa.oznaka],
      ...(m.s.sifra ? { sifra: m.s.sifra } : {}),
      ...(m.s.gtin ? { gtin: m.s.gtin } : {}),
    };
    // Bez popusta na stavci: cena kupca ostaje tačno kakva je zadata (0,333 × 99,99 = 33,30, cena 99,99, ne 100,00).
    const delovi =
      novi === m.ukupno
        ? [{ ...osnova, kolicina: m.s.kolicina, cena: m.s.cena, ukupno: m.ukupno }]
        : stavkePoslePopusta(osnova, m.s.kolicina, novi);
    if (!delovi) {
      razlozi.push({ kod: 'neslaganje_iznosa', detalj: `„${m.s.naziv}“: popust ne može da se rasporedi do pare.` });
      return;
    }
    for (const d of delovi) sastavljene.push({ stavka: d, stopa: m.stopa });
  });
  if (razlozi.length || !pl.ok) return { ok: false, razlozi };

  const ukupno = izBigInt(sastavljene.reduce((z, s) => z + BigInt(s.stavka.ukupno), 0n));
  const r1 = proveriDoPare(ukupno, zahtev.ocekivaniIznos, 'Zbir stavki');
  const zaPlacanje = opcije.avans ? oduzmi(ukupno, opcije.avans.placeno) : ukupno;
  const r2 = opcije.bezProverePlacanja ? undefined : proveriDoPare(zbirPlacanja(pl.placanja), zaPlacanje, opcije.avans ? 'Zbir plaćanja (bez avansa)' : 'Zbir plaćanja');
  if (r1) razlozi.push(r1);
  if (r2) razlozi.push(r2);
  if (razlozi.length) return { ok: false, razlozi };

  // Probno okruženje = sandbox PU (zaseban sistem, bez poreskog dejstva). Šalje se tražena vrsta,
  // jer uzorci za odobrenje moraju biti pravi Promet/Avans/Kopija/Predračun (R-031). Obuka je posebna vrsta.
  const vrsta: VrstaRacuna = opcije.vrsta;
  const racun: PripremljenRacun = {
    vrsta,
    transakcija: opcije.transakcija,
    stavke: sastavljene.map((s) => s.stavka),
    placanja: opcije.avans ? placanjaOstatka(pl.placanja, opcije.avans) : pl.placanja,
    ...(opcije.avans ? { avans: opcije.avans } : {}),
    ukupno,
    porezi: poreziPoOznaci(sastavljene.map((s) => ({ ukupno: s.stavka.ukupno, stopa: s.stopa }))),
    kasir: zahtev.kasir,
    ...(kupac ? { kupac } : {}),
    ...(opcije.referenca ? { referenca: opcije.referenca } : {}),
    ...(zahtev.napomena ? { napomena: zahtev.napomena } : {}),
    ...(zahtev.posTime ? { posTime: zahtev.posTime } : {}),
  };
  return { ok: true, racun };
}
