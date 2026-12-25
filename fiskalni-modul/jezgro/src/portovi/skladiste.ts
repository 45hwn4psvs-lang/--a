import type { AvansniLanac } from '../domen/avans.js';
import type { PoreskeStope, StanjeObrade } from '../domen/tipovi.js';
import type { ZapisRacuna, ZapisToka } from '../domen/zapis.js';
import type { FilterRacuna, RezultatPretrage, Stranica, ZbirRacuna } from '../servis/pretraga.js';

export type Rezervacija = { nov: true } | { nov: false; zapisId: string; hesTela: string };

/** Samo ono što traži provera niza `totalCounter` (bez celog zapisa). */
export interface BrojacRacuna {
  zapisId: string;
  /** Čiji je brojač: `requestedBy`, a bez njega `signedBy`. */
  potpisnik: string;
  totalCounter: number;
  /** PFR vreme računa. */
  vreme: Date;
}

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
 * - `dodajTok` samo dodaje; `tok` uz `sacuvaj` se upisuje u istoj transakciji kao zapis.
 */
export interface Skladiste {
  rezervisiKljuc(kljuc: string, hesTela: string, zapisId: string): Promise<Rezervacija>;
  sacuvaj(z: ZapisRacuna, tok?: ZapisToka[]): Promise<void>;
  procitaj(id: string): Promise<ZapisRacuna | undefined>;
  /** Zapis čiji je `kljuc` jednak zadatom (njegov `id` ne mora biti onaj iz rezervacije). */
  poKljucu(kljuc: string): Promise<ZapisRacuna | undefined>;
  /**
   * Neobavezno: FISCALIZED zapisi bez stavke `dovrsen` u dnevniku. Kad postoji, `obradiNaCekanju`
   * sam dopunjava izgubljene događaje i lanac; bez njega to radi samo `oporavi()`.
   */
  nedovrseni?(): Promise<ZapisRacuna[]>;
  /**
   * Neobavezno: kandidati za naknadnu proveru kod PU (razrešeni, sa više pokušaja ili otkazani posle
   * slanja) bez stavke `naknadna_zatvorena` kojima je faza dospela (`naknadna_15m`, `naknadna_24h`, a posle
   * toga dnevno). Sme da vrati i više; bez njega jezgro čita sve razrešene zapise.
   */
  zaNaknadnuProveru?(sad: Date): Promise<ZapisRacuna[]>;
  /**
   * Brava po predmetu (prodaji), zajednička svim procesima nad istim skladištem, dok `posao` traje. Jezgro je
   * ne ugnežđuje. Bez nje brava važi samo unutar jednog procesa.
   */
  zakljucano?<T>(predmet: string, posao: () => Promise<T>): Promise<T>;
  /**
   * Neobavezno: izdati računi e-mosta sa PFR vremenom od `od`, samo polja za proveru niza `totalCounter`
   * (bez njega jezgro čita sve izdate zapise).
   */
  brojaciOd?(od: Date): Promise<BrojacRacuna[]>;
  /**
   * Neobavezno: dodaje stavku samo ako u organizaciji još nema iste (`dogadjaj`, `detalj`); `false` = već
   * postoji. Atomično i među procesima (jedinstven indeks).
   */
  dodajTokJednom?(t: ZapisToka): Promise<boolean>;
  /** Neobavezno: svi zapisi porudžbine; bez njega jezgro pretražuje sve. */
  poPorudzbini?(porudzbina: string): Promise<ZapisRacuna[]>;
  poPfrBroju(pfrBroj: string): Promise<ZapisRacuna | undefined>;
  poOriginalu(originalId: string): Promise<ZapisRacuna[]>;
  poLancu(lanacId: string): Promise<ZapisRacuna[]>;
  uStanju(stanja: StanjeObrade[]): Promise<ZapisRacuna[]>;
  sviZapisi(): Promise<ZapisRacuna[]>;
  /** Lista (CN 2): najnoviji prvi; pravila filtera su u `odgovaraFilteru`. */
  pretrazi(filter: FilterRacuna, stranica?: Stranica): Promise<RezultatPretrage>;
  /** Neobavezno: zbir svih pogođenih (ista pravila kao `zbirRacuna`), bez čitanja zapisa. */
  zbir?(filter: FilterRacuna): Promise<ZbirRacuna>;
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
