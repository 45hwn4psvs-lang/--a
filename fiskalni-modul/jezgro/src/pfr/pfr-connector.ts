import type { Para } from '../domen/novac.js';
import type { PorezPoOznaci, PoreskeStope } from '../domen/tipovi.js';
import type { PripremljenRacun } from '../racun/sastavljanje.js';

export interface StatusPFR {
  stope: PoreskeStope;
  vremePFR?: Date;
  /** Opšti kodovi stanja (GSC), npr. 0000. */
  kodovi: string[];
}

/** Ono što PFR vrati posle potpisa; `journal` se čuva tačno kako je stigao. */
export interface RezultatPFR {
  pfrBroj: string;
  brojac: string;
  sdcDateTime: Date;
  ukupno: Para;
  porezi: PorezPoOznaci[];
  verificationUrl: string;
  journal: string;
  signedBy?: string;
  requestedBy?: string;
  /** `invoiceCounterExtension`: vrsta + transakcija (npr. „ПП“, „ОП“). */
  ekstenzija?: string;
  totalCounter?: number;
  transactionTypeCounter?: number;
  poruke?: string;
}

export type KlasaIshoda = 'IZDAT' | 'ODBIJEN' | 'SERTIFIKAT' | 'NIJE_POSLATO' | 'PRIVREMENO' | 'ISHOD_NEPOZNAT';

export type IshodPoziva =
  | { klasa: 'IZDAT'; rezultat: RezultatPFR }
  | { klasa: Exclude<KlasaIshoda, 'IZDAT'>; poruka: string; httpStatus?: number; retryAfterMs?: number; greske?: { polje: string; kod: string }[] };

export type IshodProvere =
  | { klasa: 'NADJEN'; rezultat: RezultatPFR }
  | { klasa: 'NE_POSTOJI' }
  /** `odbijen`: PFR nije prihvatio sertifikat ili PAK (401/403). Može biti prolazno: isti prag kao svaki nejasan odgovor. */
  | { klasa: 'NEJASNO'; poruka: string; odbijen?: boolean };

/** Zajednički interfejs za V-PFR (sada) i L-PFR (faza 3). */
export interface PfrConnector {
  readonly vrsta: 'v-pfr' | 'l-pfr';
  status(): Promise<StatusPFR>;
  attention(): Promise<boolean>;
  pin(pin: string): Promise<string>;
  createInvoice(racun: PripremljenRacun, requestId: string): Promise<IshodPoziva>;
  getInvoice(requestId: string): Promise<IshodProvere>;
}
