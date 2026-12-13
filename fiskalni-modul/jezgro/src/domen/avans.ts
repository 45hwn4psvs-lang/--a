import type { Para } from './novac.js';
import type { PlacanjeZahteva } from './zahtev.js';
import type { Placanje } from './tipovi.js';

export type StanjeLanca = 'otvoren' | 'delimicno_zatvoren' | 'zatvoren';

export interface DokumentLanca {
  zapisId: string;
  vrsta: 'uplata' | 'refundacija_avansa' | 'konacni' | 'uvoz';
  pfrBroj?: string;
  vreme: Date;
  /** Iznos po poreskoj oznaci (pozitivan za uplatu, i za refundaciju/zatvaranje). */
  poOznaci: Record<string, Para>;
}

/** Avansni lanac porudžbine. Stanje se računa iz dokumenata. */
export interface AvansniLanac {
  id: string;
  porudzbina: string;
  fiskalnoMestoId: string;
  dokumenti: DokumentLanca[];
  uvezen: boolean;
  izvorniSistem?: string;
  /** Nedovršeno zatvaranje: refundacija prošla, konačni nije. */
  zatvaranjeUToku?: { kljuc: string; refundacijaZapisId: string };
}

export interface UvozAvansa {
  porudzbina: string;
  fiskalnoMestoId: string;
  izvorniSistem: string;
  pfrBroj: string;
  vreme: Date;
  lokacija?: string;
  kasir: string;
  buyerId?: string;
  placanja: PlacanjeZahteva[] | Placanje[];
  specifikacija: Record<string, Para>;
}
