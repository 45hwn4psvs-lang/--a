import { FiskalnaGreska } from '../domen/greske.js';
import { pomnozi, type Kolicina } from '../domen/kolicina.js';
import { izBigInt, type Para } from '../domen/novac.js';
import { VrstaPlacanja, type Placanje, type PoreskaStopa, type Transakcija, type VrstaRacuna } from '../domen/tipovi.js';
import type { Kupac, ZahtevZaRacun } from '../domen/zahtev.js';
import type { ZapisRacuna } from '../domen/zapis.js';
import { poreziPoOznaci, zahtevajReferencu, type PripremljenaStavka, type PripremljenRacun, type Referenca } from '../racun/sastavljanje.js';

export interface StavkaRefundacije {
  /** Indeks stavke u originalnom (pripremljenom) računu. */
  stavka: number;
  kolicina: Kolicina;
}

/** Koliko je po stavci originala već refundirano (dokumenti koji nisu odbijeni). */
export function vecRefundirano(refundacije: ZapisRacuna[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const r of refundacije) for (const s of r.refundiraneStavke ?? []) m.set(s.stavka, (m.get(s.stavka) ?? 0) + s.kolicina);
  return m;
}

/** Stavke refundacije: zadate ili sav ostatak. Količina ≤ original − već refundirano. */
export function stavkeRefundacije(original: PripremljenRacun, vec: Map<number, number>, trazene?: StavkaRefundacije[]): StavkaRefundacije[] {
  const ostatak = (i: number) => (original.stavke[i]?.kolicina ?? 0) - (vec.get(i) ?? 0);
  const lista = trazene ?? original.stavke.map((_, i) => ({ stavka: i, kolicina: ostatak(i) as Kolicina })).filter((s) => s.kolicina > 0);
  if (!lista.length) throw new FiskalnaGreska('KOLICINA_PREKO_ORIGINALA', 'Na računu nema ništa što bi se još refundiralo.');
  const zbir = new Map<number, number>();
  for (const s of lista) {
    if (!original.stavke[s.stavka]) throw new FiskalnaGreska('NEISPRAVNA_KOLICINA', `Stavka ${s.stavka} ne postoji na originalu.`);
    if (!Number.isSafeInteger(s.kolicina) || s.kolicina <= 0) throw new FiskalnaGreska('NEISPRAVNA_KOLICINA', `Količina za stavku ${s.stavka} mora biti pozitivna.`);
    zbir.set(s.stavka, (zbir.get(s.stavka) ?? 0) + s.kolicina);
  }
  for (const [i, k] of zbir) {
    if (k > ostatak(i)) {
      throw new FiskalnaGreska('KOLICINA_PREKO_ORIGINALA', `Stavka „${original.stavke[i]?.naziv ?? i}“: traženo više nego što je ostalo za refundaciju.`, {
        stavka: i,
        trazeno: k,
        ostalo: ostatak(i),
      });
    }
  }
  return lista;
}

export interface OpcijeIzvedenog {
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  referenca: Referenca;
  stavke?: StavkaRefundacije[];
  placanja?: Placanje[];
  kupac?: Kupac;
  kasir?: string;
}

/**
 * Dokument izveden iz originala (refundacija, storno, kopija): iste cene i oznake kao original,
 * porezi ponovo po oznaci. Plaćanja: zadata, ili originalna kad je ceo iznos, ili jedina vrsta originala.
 */
export function izvedeniRacun(original: PripremljenRacun, o: OpcijeIzvedenog): PripremljenRacun {
  zahtevajReferencu(o.vrsta, o.transakcija, o.referenca);
  const stavke: PripremljenaStavka[] = o.stavke
    ? o.stavke.map((s) => {
        const os = original.stavke[s.stavka];
        if (!os) throw new FiskalnaGreska('NEISPRAVNA_KOLICINA', `Stavka ${s.stavka} ne postoji na originalu.`);
        return { ...os, kolicina: s.kolicina, ukupno: pomnozi(s.kolicina, os.cena) };
      })
    : original.stavke.map((s) => ({ ...s }));
  const stope = new Map(original.porezi.map((p) => [p.oznaka, p.stopa]));
  const zaPorez = stavke.map((s) => {
    const oznaka = s.oznake[0] ?? '';
    const stopa: PoreskaStopa = { oznaka, stopa: stope.get(oznaka) ?? 0, naziv: '', kategorija: '', vaziOd: new Date(0) };
    return { ukupno: s.ukupno, stopa };
  });
  const ukupno = izBigInt(stavke.reduce((z, s) => z + BigInt(s.ukupno), 0n));

  // Kopija konačnog ostaje kakva je bila; refundacija vraća i deo plaćen avansom.
  const avans = o.vrsta === 'Copy' && o.transakcija === original.transakcija ? original.avans : undefined;
  const izvorna = avans || !original.avans ? original.placanja : spojiPlacanja(original.placanja, original.avans.placanja);

  let placanja: Placanje[];
  if (o.placanja) {
    placanja = o.placanja;
  } else if (ukupno === original.ukupno) {
    placanja = izvorna;
  } else {
    const vrste = [...new Set(izvorna.map((p) => p.vrsta))];
    if (vrste.length !== 1 || vrste[0] === undefined) {
      throw new FiskalnaGreska('PLACANJE_NEJASNO', 'Original je plaćen na više načina: navedite kako se vraća novac.');
    }
    placanja = [{ vrsta: vrste[0], iznos: ukupno }];
  }
  const zbirPl = placanja.reduce((z, p) => z + BigInt(p.iznos), BigInt(avans?.placeno ?? 0));
  if (zbirPl !== BigInt(ukupno)) throw new FiskalnaGreska('PLACANJE_NEJASNO', 'Zbir plaćanja nije jednak iznosu dokumenta.');

  const kupac = o.kupac ?? original.kupac;
  return {
    vrsta: o.vrsta,
    transakcija: o.transakcija,
    stavke,
    placanja,
    ukupno,
    porezi: poreziPoOznaci(zaPorez),
    kasir: o.kasir ?? original.kasir,
    ...(kupac ? { kupac } : {}),
    referenca: o.referenca,
    ...(original.napomena ? { napomena: original.napomena } : {}),
    ...(avans ? { avans } : {}),
  };
}

/** Zbir po vrsti plaćanja, bez nultih. */
function spojiPlacanja(...liste: Placanje[][]): Placanje[] {
  const m = new Map<VrstaPlacanja, bigint>();
  for (const p of liste.flat()) m.set(p.vrsta, (m.get(p.vrsta) ?? 0n) + BigInt(p.iznos));
  return [...m].filter(([, iznos]) => iznos !== 0n).map(([vrsta, iznos]) => ({ vrsta, iznos: izBigInt(iznos) }));
}

/** Zahtev koji se čuva uz izvedeni dokument (za ponovno slanje, Minimax i ekran). */
export function zahtevIzRacuna(kljuc: string, original: ZapisRacuna, r: PripremljenRacun, sad: Date): ZahtevZaRacun {
  const z: ZahtevZaRacun = {
    kljucIdempotentnosti: kljuc,
    prodavnica: original.prodavnica,
    kanal: original.kanal,
    porudzbina: original.porudzbina,
    vremeOdluke: sad,
    kasir: r.kasir,
    stavke: r.stavke.map((s) => ({ naziv: s.naziv, kolicina: s.kolicina, cena: s.cena, ...(s.sifra ? { sifra: s.sifra } : {}), ...(s.gtin ? { gtin: s.gtin } : {}) })),
    placanja: r.placanja.map((p) => ({ naziv: VrstaPlacanja[p.vrsta] ?? String(p.vrsta), iznos: p.iznos })),
    ocekivaniIznos: r.ukupno as Para,
  };
  if (original.lokacija !== undefined) z.lokacija = original.lokacija;
  if (r.kupac) z.kupac = r.kupac;
  if (r.napomena) z.napomena = r.napomena;
  return z;
}
