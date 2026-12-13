import type { MinimaxMesto } from '../domen/fiskalno-mesto.js';
import type { Para } from '../domen/novac.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { KlasaIshoda } from '../pfr/pfr-connector.js';

/** Šta Minimax vrati za izdat račun. TODO(e-most): tačno šta postojeći kod Računa dobija od Minimax-a. */
export interface IzdatUMinimaxu {
  pfrBroj: string;
  vreme: Date;
  ukupno: Para;
  brojUMinimaxu?: string;
  verificationUrl?: string;
  journal?: string;
}

export type IshodMinimaxa =
  | { klasa: 'IZDAT'; racun: IzdatUMinimaxu }
  | { klasa: Exclude<KlasaIshoda, 'IZDAT'>; poruka: string };

export type ProveraUMinimaxu = { klasa: 'NADJEN'; racun: IzdatUMinimaxu } | { klasa: 'NE_POSTOJI' } | { klasa: 'NEJASNO'; poruka: string };

/**
 * Postojeće izdavanje kroz Minimax (blagajna). E-most ga pravi oko svog koda Računa
 * **bez promene ponašanja**. `requestId` služi kao ključ idempotentnosti prema Minimax-u. TODO(e-most).
 */
export interface MinimaxPort {
  izdaj(mesto: MinimaxMesto, zahtev: ZahtevZaRacun, requestId: string): Promise<IshodMinimaxa>;
  proveri(mesto: MinimaxMesto, requestId: string): Promise<ProveraUMinimaxu>;
  status(mesto: MinimaxMesto): Promise<{ ok: boolean; greska?: string }>;
}
