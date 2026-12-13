import type { AvansniLanac } from '../domen/avans.js';
import type { PoreskeStope, StanjeObrade } from '../domen/tipovi.js';
import type { ZapisRacuna, ZapisToka } from '../domen/zapis.js';

export type Rezervacija = { nov: true } | { nov: false; zapisId: string; hesTela: string };

/**
 * Skladište zapisa. E-most implementira nad bazom: `rezervisiKljuc` mora biti atomičan
 * (jedinstven ključ), `dodajTok` samo dodaje.
 */
export interface Skladiste {
  rezervisiKljuc(kljuc: string, hesTela: string, zapisId: string): Promise<Rezervacija>;
  sacuvaj(z: ZapisRacuna): Promise<void>;
  procitaj(id: string): Promise<ZapisRacuna | undefined>;
  poKljucu(kljuc: string): Promise<ZapisRacuna | undefined>;
  poPfrBroju(pfrBroj: string): Promise<ZapisRacuna | undefined>;
  poOriginalu(originalId: string): Promise<ZapisRacuna[]>;
  poLancu(lanacId: string): Promise<ZapisRacuna[]>;
  uStanju(stanja: StanjeObrade[]): Promise<ZapisRacuna[]>;
  sviZapisi(): Promise<ZapisRacuna[]>;
  dodajTok(t: ZapisToka): Promise<void>;
  tok(zapisId: string): Promise<ZapisToka[]>;
  stope(mestoId: string): Promise<PoreskeStope | undefined>;
  sacuvajStope(mestoId: string, s: PoreskeStope): Promise<void>;
  lanac(id: string): Promise<AvansniLanac | undefined>;
  lanacPorudzbine(porudzbina: string): Promise<AvansniLanac | undefined>;
  sacuvajLanac(l: AvansniLanac): Promise<void>;
  obrisiLanac(id: string): Promise<void>;
  sviLanci(): Promise<AvansniLanac[]>;
}
