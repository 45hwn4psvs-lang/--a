import { statusIzStanja, type Kanal, type StatusRacuna, type Transakcija, type VrstaPlacanja, type VrstaRacuna } from '../domen/tipovi.js';
import { izBigInt, type Para } from '../domen/novac.js';
import type { ZapisRacuna } from '../domen/zapis.js';

export type Potpis = 'v-pfr' | 'l-pfr' | 'minimax';

/** Filteri liste (CN 2). Prazan niz ili izostavljeno = bez ograničenja. */
export interface FilterRacuna {
  od?: Date;
  do?: Date;
  prodavnica?: string[];
  fiskalnoMesto?: string[];
  kanal?: Kanal[];
  lokacija?: string[];
  kasir?: string[];
  vrsta?: VrstaRacuna[];
  transakcija?: Transakcija[];
  placanje?: VrstaPlacanja[];
  status?: StatusRacuna[];
  potpis?: Potpis[];
  iznosOd?: Para;
  iznosDo?: Para;
  /** PFR broj, porudžbina, kupac, iznos, broj u Minimax-u. */
  tekst?: string;
}

/** Vreme za listu: vreme PFR-a, a dok ga nema, vreme prijema. */
export const vremeZapisa = (z: ZapisRacuna): Date => z.rezultat?.sdcDateTime ?? z.kreiran;

const u = <T>(lista: T[] | undefined, v: T | undefined): boolean => !lista?.length || (v !== undefined && lista.includes(v));

/** Za pretragu teksta: bez kvačica, đ → dj, mala slova. Skladište koje filtrira u bazi primenjuje isto. */
export function normalizujZaPretragu(t: string): string {
  return t.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/g, 'dj').replace(/Đ/g, 'Dj').toLowerCase();
}

/** Ista pravila e-most prevodi u upit nad bazom; memorijsko skladište ih koristi direktno. */
export function odgovaraFilteru(z: ZapisRacuna, f: FilterRacuna): boolean {
  const t = vremeZapisa(z).getTime();
  if (f.od && t < f.od.getTime()) return false;
  if (f.do && t >= f.do.getTime()) return false;
  if (!u(f.prodavnica, z.prodavnica)) return false;
  if (!u(f.fiskalnoMesto, z.fiskalnoMestoId)) return false;
  if (!u(f.kanal, z.kanal)) return false;
  if (!u(f.lokacija, z.lokacija)) return false;
  if (!u(f.kasir, z.kasir)) return false;
  if (!u(f.vrsta, z.vrsta)) return false;
  if (!u(f.transakcija, z.transakcija)) return false;
  if (!u(f.status, statusIzStanja(z.stanje))) return false;
  if (!u(f.potpis, z.potpis)) return false;
  if (f.placanje?.length && !(z.pripremljen?.placanja ?? []).some((p) => f.placanje?.includes(p.vrsta))) return false;
  const iznos = z.rezultat?.ukupno ?? z.ukupno;
  if (f.iznosOd !== undefined && (iznos === undefined || iznos < f.iznosOd)) return false;
  if (f.iznosDo !== undefined && (iznos === undefined || iznos > f.iznosDo)) return false;
  if (f.tekst?.trim()) {
    const q = normalizujZaPretragu(f.tekst.trim());
    const polja = [
      z.rezultat?.pfrBroj,
      z.porudzbina,
      z.pripremljen?.kupac?.buyerId,
      z.brojUMinimaxu,
      z.kasir,
      iznos !== undefined ? (iznos / 100).toFixed(2) : undefined,
      iznos !== undefined ? (iznos / 100).toFixed(2).replace('.', ',') : undefined,
    ];
    if (!polja.some((p) => p !== undefined && normalizujZaPretragu(p).includes(q))) return false;
  }
  return true;
}

export interface Stranica {
  /** Preskoči ovoliko (posle `posle`, ako je zadat). Za duboke stranice koristiti `posle`, ne `od`. */
  od: number;
  broj: number;
  /** Kursor iz `sledeca` prethodne strane (neproziran, važi za isto skladište): straničenje po ključu. */
  posle?: string;
  /** Ne broji sve pogođene zapise (`ukupno` je tada 0). */
  bezUkupno?: boolean;
}

export interface RezultatPretrage {
  zapisi: ZapisRacuna[];
  ukupno: number;
  /** Postoji kad ima još zapisa posle ove strane. */
  sledeca?: string;
}

/** Zbir za izabrano (iznad tabele): samo izdati računi; kopije, predračuni i obuka se ne broje u promet. */
export interface ZbirRacuna {
  broj: number;
  promet: Para;
  refundacije: Para;
}

export function zbirRacuna(zapisi: ZapisRacuna[]): ZbirRacuna {
  let promet = 0n;
  let refundacije = 0n;
  for (const z of zapisi) {
    if (z.stanje !== 'FISCALIZED' || !z.rezultat) continue;
    if (z.vrsta === 'Copy' || z.vrsta === 'Proforma' || z.vrsta === 'Training') continue;
    if (z.transakcija === 'Sale') promet += BigInt(z.rezultat.ukupno);
    else refundacije += BigInt(z.rezultat.ukupno);
  }
  return { broj: zapisi.length, promet: izBigInt(promet), refundacije: izBigInt(refundacije) };
}
