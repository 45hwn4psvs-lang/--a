import type { FiskalnoMesto } from '../domen/fiskalno-mesto.js';
import type { PoreskeStope, RazlogZaPregled } from '../domen/tipovi.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { IdentitetPfr } from '../domen/zapis.js';
import type { IshodPoziva, IshodProvere } from '../pfr/pfr-connector.js';
import type { OpcijeSastavljanja, PripremljenRacun, Tabele } from '../racun/sastavljanje.js';

export type RezultatPripreme = { ok: true; racun: PripremljenRacun } | { ok: false; razlozi: RazlogZaPregled[] };

export interface StanjeVeze {
  ok: boolean;
  /** Vreme kako ga PFR javlja (razlika sa našim satom je znak problema). */
  vremePFR?: Date;
  stope?: PoreskeStope;
  /** L-PFR: da li uređaj odgovara. */
  attention?: boolean;
  sertifikatVaziDo?: Date;
  greska?: string;
}

/**
 * Ko izdaje fiskalni račun (PR 2). Ostatak sistema ne zna koji je PFR/konektor aktivan.
 * `pripremi` je odvojen od `izdaj` da bi zapis sa pripremljenim računom postojao pre poziva PFR-a.
 */
export interface FiscalProvider {
  readonly sistem: 'emost' | 'minimax';
  pripremi(zahtev: ZahtevZaRacun, mesto: FiskalnoMesto, tabele: Tabele, opcije: OpcijeSastavljanja): Promise<RezultatPripreme>;
  izdaj(mesto: FiskalnoMesto, racun: PripremljenRacun, requestId: string, zahtev: ZahtevZaRacun): Promise<IshodPoziva>;
  proveri(mesto: FiskalnoMesto, requestId: string): Promise<IshodProvere>;
  proveriVezu(mesto: FiskalnoMesto): Promise<StanjeVeze>;
  /** Neobavezno: identitet koji se pamti uz svaki pokušaj; GET ide samo pod istim. */
  identitet?(mesto: FiskalnoMesto): Promise<IdentitetPfr>;
  /**
   * Neobavezno: mesto podešeno na ranije zabeležen identitet (stari URL, UID, sertifikat), za GET po
   * starim pokušajima. `undefined` kad stari sertifikat više nije dostupan.
   */
  zaIdentitet?(mesto: FiskalnoMesto, identitet: IdentitetPfr): Promise<FiskalnoMesto | undefined>;
}
