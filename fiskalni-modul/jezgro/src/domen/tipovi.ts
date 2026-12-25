import type { Para } from './novac.js';

/** TaxCore `invoiceType` (ekran: Promet, Predračun, Kopija, Obuka, Avans). */
export type VrstaRacuna = 'Normal' | 'Proforma' | 'Copy' | 'Training' | 'Advance';
/** TaxCore `transactionType` (ekran: Prodaja, Refundacija). */
export type Transakcija = 'Sale' | 'Refund';

/** TaxCore `paymentType` 0..6. */
export enum VrstaPlacanja {
  Other = 0,
  Cash = 1,
  Card = 2,
  Check = 3,
  WireTransfer = 4,
  Voucher = 5,
  /** Instant plaćanje. */
  MobileMoney = 6,
}

/** PDV oznake iz PIM-a (`proizvodi[].atributi.pdv_stopa`). */
export type PimOznaka = 'S20' | 'S10' | 'Z' | 'E' | 'OE';
export const PIM_OZNAKE: readonly PimOznaka[] = ['S20', 'S10', 'Z', 'E', 'OE'];

/** Oznaka sa računa kako je daje PFR (Ђ, Е, Г, А…). Nikad zakucana u kodu. */
export type PoreskaOznakaPU = string;

/** Stopa u stotim delovima procenta: 20% = 2000. */
export type Stopa = number;

export interface PoreskaStopa {
  oznaka: PoreskaOznakaPU;
  stopa: Stopa;
  naziv: string;
  kategorija: string;
  vaziOd: Date;
  /** Ako je PFR javio kraj važenja. */
  vaziDo?: Date;
}

/** Snimak stopa iz PFR `status` poziva. */
export interface PoreskeStope {
  stope: PoreskaStopa[];
  preuzeto: Date;
}

export type Kanal = 'sajt' | 'pos' | 'b2b' | 'rucno';
export type Stampa = 'a4' | 'termalno-80' | 'termalno-58';

/** Unutrašnje stanje obrade (PR 4). */
export type StanjeObrade =
  | 'RECEIVED'
  | 'SUBMITTING'
  | 'FISCALIZED'
  | 'REJECTED'
  | 'NOT_FISCALIZED'
  | 'OUTCOME_UNKNOWN'
  | 'RECONCILING'
  | 'ZA_PREGLED'
  /** Odustalo se: sigurno nije kod PU (nikad poslato ili GET kaže da ne postoji). */
  | 'OTKAZAN';

/** Status koji korisnik vidi (CN 2). Tekst daje e-most. */
export type StatusRacuna = 'izdat' | 'u_obradi' | 'odbijen' | 'ishod_nepoznat' | 'za_pregled' | 'otkazan';

export function statusIzStanja(s: StanjeObrade): StatusRacuna {
  switch (s) {
    case 'FISCALIZED':
      return 'izdat';
    case 'REJECTED':
      return 'odbijen';
    case 'OUTCOME_UNKNOWN':
    case 'RECONCILING':
      return 'ishod_nepoznat';
    case 'ZA_PREGLED':
      return 'za_pregled';
    case 'OTKAZAN':
      return 'otkazan';
    case 'RECEIVED':
    case 'SUBMITTING':
    case 'NOT_FISCALIZED':
      return 'u_obradi';
  }
}

export type RazlogZaPregledKod =
  | 'stavka_bez_stope'
  | 'nepoznato_placanje'
  | 'ishod_nepoznat'
  | 'neslaganje_iznosa'
  | 'avans_ne_odgovara_konacnom'
  | 'sertifikat_istekao'
  | 'nema_pravila'
  | 'mesto_zakljucano'
  | 'konacni_nije_izdat_posle_refundacije'
  | 'odbijen'
  | 'neispravan_zahtev'
  | 'sertifikat_odbijen'
  | 'pfr_nedostupan'
  | 'duplikat_kod_pu'
  | 'tudji_racun'
  | 'ogranicenje_ponavljanja'
  | 'identitet_pfr_promenjen'
  /** Zamena čeka jer se raniji dokument iste prodaje ne može proveriti kod PU. */
  | 'raniji_neproveren'
  /** GET po računu ni 24 h posle slanja ne daje odgovor. */
  | 'provera_bez_odgovora'
  /** Račun nađen kod PU pošto je operater odbacio zapis, a prodaja ima i drugi račun. */
  | 'potreban_storno'
  /** Račun nađen kod PU pošto je operater odbacio zapis, i jedini je račun prodaje: ne stornirati bez provere. */
  | 'odluka_opovrgnuta_proveriti'
  /** Brava je izgubljena posle upisa zapisa; prodaja se proverava ponovo pre prvog slanja. */
  | 'brava_izgubljena';

export interface RazlogZaPregled {
  kod: RazlogZaPregledKod;
  /** Jedna rečenica za ekran (e-most je može zameniti svojim tekstom po `kod`). */
  detalj: string;
}

export interface PorezPoOznaci {
  oznaka: PoreskaOznakaPU;
  stopa: Stopa;
  osnovica: Para;
  porez: Para;
}

export interface Placanje {
  vrsta: VrstaPlacanja;
  iznos: Para;
}
