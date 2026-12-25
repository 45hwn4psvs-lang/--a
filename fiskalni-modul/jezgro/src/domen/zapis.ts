import type { Kolicina } from './kolicina.js';
import type { Para } from './novac.js';
import type { Kanal, RazlogZaPregled, StanjeObrade, Stampa, Transakcija, VrstaRacuna } from './tipovi.js';
import type { PlacenoAvansom, PripremljenRacun, Referenca } from '../racun/sastavljanje.js';
import type { KlasaIshoda, RezultatPFR } from '../pfr/pfr-connector.js';
import type { ZahtevZaRacun } from './zahtev.js';

/** Pod čim PFR vidi zahteve: GET po RequestId-u pod drugim identitetom može lažno da kaže „ne postoji“. */
export interface IdentitetPfr {
  uid?: string;
  url: string;
  /** SHA-256 klijentskog .pfx fajla. */
  sertifikat?: string;
  /** Referenca na tajnu pod kojom je poslato: posle zamene sertifikata provera ide starim. */
  sertifikatRef?: string;
}

/** Ručna odluka o nalazu koji jezgro ne sme samo da razreši; ostaje i u dnevniku. */
export interface OdlukaOperatera {
  vrsta: 'prihvaceno' | 'odbaceno';
  operater: string;
  razlog: string;
  vreme: Date;
  /** Prijavljeni nalog (npr. id API ključa), uz ime koje je operater upisao. */
  nalog?: string;
  /**
   * Operater je uz dokaz potvrdio da račun ne postoji kod PU, iako provera to nije mogla da potvrdi.
   * Takav zapis se proverava i dalje (dnevno, bez roka), a kasni nalaz traži storno.
   */
  dokazNePostoji?: string;
}

/** Jedno slanje PFR-u. Upisuje se pre POST-a, a `kraj` i `klasa` po završetku. */
export interface PokusajSlanja {
  broj: number;
  /** RequestId je različit za svaki pokušaj; provera kod PU prolazi kroz sve. */
  requestId: string;
  pocetak: Date;
  /** Najduže trajanje poziva; služi kad `kraj` nije upisan (pad procesa). */
  rokMs: number;
  kraj?: Date;
  klasa?: KlasaIshoda;
  /** PFR je odbio sertifikat odgovorom: pre novog ključa za istu prodaju ide GET. */
  proveriPreNovog?: boolean;
  /** Identitet pod kojim je poslato; nema ga kod starijih zapisa. */
  identitet?: IdentitetPfr;
  /** ESIR broj pod kojim je ovaj pokušaj poslat. */
  esirBroj?: string;
}

/** Zapis jednog fiskalnog dokumenta (oblik `fiskal.racuni`, PR 2b). Nepromenljiv posle PFR broja. */
export interface ZapisRacuna {
  /** Dodeljuje server (nasumične cifre, najviše 32); ne zavisi od klijentovog ključa. */
  id: string;
  /** Tenant (ADR (e)). Obavezan u servisu nad više organizacija. */
  organizationId?: string;
  kljuc: string;
  hesTela: string;
  /** RequestId poslednjeg pokušaja. */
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
  pokusajiSlanja?: PokusajSlanja[];
  /** Prvi odgovor „ne postoji“ posle poslednjeg slanja; drugi, posle mirovanja, dozvoljava ponavljanje. */
  nePostojiOd?: Date;
  /** Id zapisa čiji je ovo višak kod PU. Duplikat ne razdužuje zalihe i ne objavljuje `racun.fiskalizovan`. */
  duplikatOd?: string;
  /** Refundacija ili storno duplikata: roba nije ni bila razdužena, pa se ne vraća na stanje. */
  bezZaliha?: boolean;
  /** Dokument koji ispravlja duplikat: `duplikatOd` tog duplikata (ide u događaj). */
  ispravljaDuplikat?: string;
  /** ESIR broj pod kojim je poslat pokušaj čiji je ovo račun (odnosno poslednji). */
  esirBroj?: string;
  /** Konačni račun posle avansa: deo pokriven avansom (PFR dobija samo plaćanja za ostatak). */
  avans?: PlacenoAvansom;
  odluka?: OdlukaOperatera;
  /** Deo porudžbine, kad ona legitimno ima više računa. */
  deo?: string;
  /** Razlozi zbog kojih se dokument ne šalje (čuva se za oporavak posle pada). */
  zaustavi?: RazlogZaPregled[];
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
