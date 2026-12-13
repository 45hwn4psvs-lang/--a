import type { Kolicina } from './kolicina.js';
import type { Para } from './novac.js';
import type { Kanal, RazlogZaPregled, StanjeObrade, Stampa, Transakcija, VrstaRacuna } from './tipovi.js';
import type { PripremljenRacun, Referenca } from '../racun/sastavljanje.js';
import type { RezultatPFR } from '../pfr/pfr-connector.js';
import type { ZahtevZaRacun } from './zahtev.js';

/** Zapis jednog fiskalnog dokumenta (oblik `fiskal.racuni`, PR 2b). Nepromenljiv posle PFR broja. */
export interface ZapisRacuna {
  id: string;
  kljuc: string;
  hesTela: string;
  requestId: string;
  provajder: 'emost' | 'minimax';
  fiskalnoMestoId?: string;
  /** Ko potpisuje: V-PFR, L-PFR ili Minimax (filter „potpis“). */
  potpis?: 'v-pfr' | 'l-pfr' | 'minimax';
  stampa?: Stampa;
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  prodavnica: string;
  kanal: Kanal;
  lokacija?: string;
  porudzbina: string;
  kasir: string;
  stanje: StanjeObrade;
  razlozi: RazlogZaPregled[];
  pokusaji: number;
  sledeciPokusaj?: Date;
  /** Račun kako je poslat PFR-u (za ponovno slanje istim RequestId-em i za refundacije). */
  pripremljen?: PripremljenRacun;
  /** Zahtev iz kog je račun nastao (za ponovno slanje i Minimax). */
  zahtev?: ZahtevZaRacun;
  rezultat?: RezultatPFR;
  /** Ukupno po našem računu (pre PFR odgovora). */
  ukupno?: Para;
  referenca?: Referenca;
  lanacId?: string;
  /** Uloga u avansnom lancu. */
  ulogaULancu?: 'uplata' | 'zatvaranje' | 'povracaj' | 'konacni';
  /** Za refundaciju: id originalnog zapisa. */
  originalId?: string;
  /** Za refundaciju: koje stavke originala (indeks u pripremljenom računu) i koliko. */
  refundiraneStavke?: { stavka: number; kolicina: Kolicina }[];
  /** Kopija refundacije kod gotovine: štampa liniju za potpis kupca. */
  potpisKupca?: boolean;
  /** Kod storna: obavezan razlog. */
  razlogStorna?: string;
  /** Broj dokumenta u Minimax-u (kad je izdao Minimax). */
  brojUMinimaxu?: string;
  kreiran: Date;
  azuriran: Date;
  verzija: number;
}

/** Dnevnik samo za dodavanje. Bez tajni. */
export interface ZapisToka {
  zapisId: string;
  vreme: Date;
  dogadjaj: string;
  izStanja?: StanjeObrade;
  uStanje?: StanjeObrade;
  detalj?: string;
}
