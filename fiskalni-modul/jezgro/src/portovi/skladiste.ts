import type { AvansniLanac } from '../domen/avans.js';
import type { PoreskeStope, StanjeObrade } from '../domen/tipovi.js';
import type { ZapisRacuna, ZapisToka } from '../domen/zapis.js';
import type { FilterRacuna, RezultatPretrage, Stranica } from '../servis/pretraga.js';

export type Rezervacija = { nov: true } | { nov: false; zapisId: string; hesTela: string };

/**
 * Skladište zapisa, ograničeno na jednu organizaciju. E-most implementira nad bazom.
 *
 * Obaveze (bez njih mogu nastati dva računa):
 * - `rezervisiKljuc` je atomičan (jedinstven ključ) i trajan. Jezgro ga koristi i za ključ prodaje
 *   (`prodaja:<heš>#<mesto>.<generacija>`), koji nema zapis sa tim `kljuc`;
 * - `sacuvaj` je CAS: verzija 1 samo INSERT (postojeći `id` → KONFLIKT_VERZIJE), verzija n samo
 *   UPDATE nad verzijom n−1 (inače KONFLIKT_VERZIJE);
 * - svaka metoda je trajno upisana kad se vrati. SUBMITTING mora biti commit-ovan pre HTTP poziva,
 *   pa se transakcija nikad ne drži otvorena preko PFR poziva;
 * - `dodajTok` samo dodaje.
 */
export interface Skladiste {
  rezervisiKljuc(kljuc: string, hesTela: string, zapisId: string): Promise<Rezervacija>;
  sacuvaj(z: ZapisRacuna): Promise<void>;
  procitaj(id: string): Promise<ZapisRacuna | undefined>;
  /** Zapis čiji je `kljuc` jednak zadatom (njegov `id` ne mora biti onaj iz rezervacije). */
  poKljucu(kljuc: string): Promise<ZapisRacuna | undefined>;
  /**
   * Neobavezno: FISCALIZED zapisi bez stavke `dovrsen` u dnevniku. Kad postoji, `obradiNaCekanju`
   * sam dopunjava izgubljene događaje i lanac; bez njega to radi samo `oporavi()`.
   */
  nedovrseni?(): Promise<ZapisRacuna[]>;
  poPfrBroju(pfrBroj: string): Promise<ZapisRacuna | undefined>;
  poOriginalu(originalId: string): Promise<ZapisRacuna[]>;
  poLancu(lanacId: string): Promise<ZapisRacuna[]>;
  uStanju(stanja: StanjeObrade[]): Promise<ZapisRacuna[]>;
  sviZapisi(): Promise<ZapisRacuna[]>;
  /** Lista (CN 2): najnoviji prvi; pravila filtera su u `odgovaraFilteru`. */
  pretrazi(filter: FilterRacuna, stranica?: Stranica): Promise<RezultatPretrage>;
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
