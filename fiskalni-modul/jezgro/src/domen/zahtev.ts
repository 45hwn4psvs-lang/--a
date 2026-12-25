import type { Kolicina } from './kolicina.js';
import type { Para } from './novac.js';
import type { Kanal, PimOznaka } from './tipovi.js';

export interface StavkaZahteva {
  /** Naziv sa jedinicom mere, kako ide na račun. */
  naziv: string;
  sifra?: string;
  gtin?: string;
  kolicina: Kolicina;
  /** Jedinična cena sa PDV-om, u parama. */
  cena: Para;
  pimOznaka?: PimOznaka;
  /** Obavezno za Z i E (osnov za nultu stopu ili oslobođenje). */
  osnovOslobodjenja?: string;
}

export interface PlacanjeZahteva {
  /** Naziv načina plaćanja iz prodavnice (npr. „Kartica (banka)“). */
  naziv: string;
  /** Primljeno od kupca. */
  iznos: Para;
  /** Vraćeno kupcu (samo gotovina). */
  kusur?: Para;
}

export interface Kupac {
  /** Format `šifra:broj`, npr. `10:123456789`. */
  buyerId: string;
  buyerCostCenterId?: string;
}

/** Neutralan zahtev za račun (bez Shopify tipova). E-most ga pravi iz porudžbine. */
export interface ZahtevZaRacun {
  kljucIdempotentnosti: string;
  prodavnica: string;
  kanal: Kanal;
  lokacija?: string;
  porudzbina: string;
  /**
   * Obavezno za svaki sledeći račun iste vrste za istu porudžbinu (paket, rata).
   * Bez njega (ili sa istim) vraća se postojeći zapis, bez obzira na ključ idempotentnosti.
   */
  deo?: string;
  /**
   * Izričit nov račun za istu porudžbinu i sadržaj posle pune refundacije. Bez njega (i bez `deo`)
   * takav zahtev se odbija (`PRODAJA_ZAUZETA`).
   */
  ponovnoIzdavanje?: boolean;
  /** Uplata za sajt, transakcija za POS. */
  vremeOdluke: Date;
  /** Ime i prezime; za internet „WEB KASA“. */
  kasir: string;
  stavke: StavkaZahteva[];
  /** Popust na nivou računa (pozitivan iznos). */
  popust?: Para;
  placanja: PlacanjeZahteva[];
  kupac?: Kupac;
  /** Iznos koji prodavnica očekuje; mora se poklopiti do pare. */
  ocekivaniIznos: Para;
  /** Broj porudžbine i sl., ide u svaki dokument. */
  napomena?: string;
  posTime?: Date;
}
