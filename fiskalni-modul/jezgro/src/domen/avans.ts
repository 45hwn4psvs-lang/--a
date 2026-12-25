import type { Para } from './novac.js';
import type { Placanje, RazlogZaPregled } from './tipovi.js';
import type { Kupac } from './zahtev.js';

export type StanjeLanca = 'otvoren' | 'delimicno_zatvoren' | 'zatvoren';

/**
 * Dokument u lancu. Iznosi su po poreskoj oznaci PU (bruto).
 * - uplata / uvoz: avans primljen;
 * - zatvaranje: Advance Refund pri izdavanju konačnog (avans „potrošen“ na robu);
 * - povracaj: Advance Refund kad se novac vraća kupcu;
 * - konacni: Normal Sale koji zatvara (samo za pregled lanca, ne menja ostatak).
 */
export interface DokumentLanca {
  zapisId?: string;
  vrsta: 'uplata' | 'uvoz' | 'zatvaranje' | 'povracaj' | 'konacni';
  pfrBroj: string;
  vreme: Date;
  poOznaci: Record<string, Para>;
  placanja: Placanje[];
  /** Stopa po oznaci (stoti delovi procenta) kako je bila na dokumentu. */
  stope: Record<string, number>;
  /** Naziv reda avansa po oznaci (refundacija avansa nosi iste nazive kao uplata). */
  nazivi?: Record<string, string>;
}

/** Avansni lanac porudžbine. Stanje se uvek računa iz dokumenata (`stanjeLanca`). */
export interface AvansniLanac {
  id: string;
  porudzbina: string;
  fiskalnoMestoId: string;
  dokumenti: DokumentLanca[];
  uvezen: boolean;
  izvorniSistem?: string;
  kupac?: Kupac;
  /** Ukupna vrednost porudžbine, ako je poznata (zaštita od preplate avansa). */
  ukupnoPorudzbine?: Para;
  /** Zatvaranje kod kog je refundacija avansa izdata, a konačni nije. */
  zatvaranjeUToku?: { kljuc: string; refundacijaZapisId: string };
  razlozi: RazlogZaPregled[];
}

/** Uvoz poslednjeg avansa izdatog u drugom sistemu (CN 4.3). */
export interface UvozAvansa {
  porudzbina: string;
  fiskalnoMestoId: string;
  izvorniSistem: string;
  pfrBroj: string;
  vreme: Date;
  lokacija?: string;
  kasir: string;
  kupac?: Kupac;
  placanja: Placanje[];
  /** Po poreskoj oznaci PU (Ђ, Е…). */
  specifikacija: Record<string, Para>;
  ukupnoPorudzbine?: Para;
}

export const idLanca = (porudzbina: string): string => `lanac:${porudzbina}`;
