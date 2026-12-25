import { idLanca, type AvansniLanac, type UvozAvansa } from '../domen/avans.js';
import { uDecimalni, type Para } from '../domen/novac.js';
import type { PimOznaka } from '../domen/tipovi.js';
import type { PlacanjeZahteva } from '../domen/zahtev.js';
import { vazecaStopa } from '../mapiranje/poreske-oznake.js';
import {
  dokumentIzZapisa,
  nazivAvansa,
  nazivAvansaZaOznaku,
  naziviLanca,
  placanjaZaRefundaciju,
  poOznaciIzRacuna,
  poslednjaUplata,
  racunAvansa,
  stanjeLanca,
  stopeLanca,
  type PoOznaci,
} from './avansni-lanac.js';
import { FiskalnaGreska, jeFiskalnaGreska } from '../domen/greske.js';
import { jeZakljucano, type FiskalnoMesto, type ResenjePU } from '../domen/fiskalno-mesto.js';
import type { Pravilo } from '../domen/pravilo.js';
import { VrstaPlacanja, type Placanje, type RazlogZaPregled, type Stampa, type Transakcija, type VrstaRacuna } from '../domen/tipovi.js';
import type { Kupac } from '../domen/zahtev.js';
import { proveriKupca } from '../racun/kupac.js';
import { zbirRacuna, type FilterRacuna, type RezultatPretrage, type Stranica, type ZbirRacuna } from './pretraga.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { IdentitetPfr, OdlukaOperatera, ZapisRacuna, ZapisToka } from '../domen/zapis.js';
import type { IshodPoziva, IshodProvere, RezultatPFR } from '../pfr/pfr-connector.js';
import { noviIdZapisa, requestIdZaPokusaj } from '../pfr/request-id.js';
import type { Logger } from '../portovi/log.js';
import type { Dogadjaj, Outbox, VrstaDogadjaja } from '../portovi/outbox.js';
import type { Clock } from '../portovi/sat.js';
import type { BrojacRacuna, Skladiste } from '../portovi/skladiste.js';
import type { FiscalProvider, StanjeVeze } from '../provajderi/fiscal-provider.js';
import { proveriDoPare } from '../racun/provera-iznosa.js';
import type { OpcijeSastavljanja, PlacenoAvansom, PripremljenRacun, Referenca, Tabele } from '../racun/sastavljanje.js';
import { izaberiFiskalnoMesto } from '../rutiranje/pravila.js';
import { Brava, hesTela, PosloviUToku } from './idempotentnost.js';
import { stavkeRefundacije, vecRefundirano, izvedeniRacun, zahtevIzRacuna, type StavkaRefundacije } from './refundacija.js';
import { dodajRazlog, prelaz, type Prelaz } from './stanja.js';
import { JEDAN_KOMAD as JEDAN } from '../domen/kolicina.js';
import { razduziZalihe, type Magacin } from './zalihe.js';
import {
  istiIdentitet,
  istiSadrzaj,
  kljucProdaje,
  krajSlanja,
  mozdaPotpisan,
  nerazresen,
  nikadPoslat,
  normalizujPorudzbinu,
  oslobodjen,
  pokusajiZaProveru,
  sigurnoNijeStiglo,
  trebaNaknadnuProveru,
  zastoNijeNas,
} from './ponavljanje.js';

/** Podešavanje koje e-most čita iz svoje baze (CN 1). */
export interface Podesavanje {
  mesta: FiskalnoMesto[];
  pravila: Pravilo[];
  resenjePU?: ResenjePU;
  tabele: Tabele;
}

export interface OpcijeServisa {
  /** Tenant: jedna instanca (i jedno skladište) po organizaciji. */
  organizationId?: string;
  /**
   * Koliko posle kraja slanja V-PFR još može da potpiše račun (ADR 0001 (d)). Pre isteka se ne
   * pita i ne šalje; „ne postoji“ važi tek posle dva odgovora razmaknuta za ovoliko.
   */
  mirovanjeMs?: number;
  /** Najduže trajanje jednog slanja (≥ timeout konektora); posle toga je SUBMITTING zaglavljen. */
  rokSlanjaMs?: number;
  /** Ukupno vreme za GET-ove dok se drži brava prodaje; posle njega je provera „bez odgovora“ (ponoviti). */
  rokProvereMs?: number;
  /** Posle ovoga se ne šalje ponovo: zapis ide na proveru uz upozorenje. */
  ogranicenja?: { najvisePokusaja?: number; najvecaStarostMs?: number };
  skladiste: Skladiste;
  outbox: Outbox;
  sat: Clock;
  log: Logger;
  podesavanje: () => Promise<Podesavanje>;
  emost: FiscalProvider;
  /** Dodaje se u koraku 10; bez njega mesto `minimax` ide za pregled. */
  minimax?: FiscalProvider;
  magacin: (u: { prodavnica: string; kanal: ZahtevZaRacun['kanal']; lokacija?: string }) => Magacin;
  /** Odlaganje ponovnog slanja: početno × 2^(pokušaj−1), najviše `najviseMs`. */
  ponavljanje?: { pocetnoMs: number; najviseMs: number };
  /** ESIR broj pod kojim se šalje; pamti se uz svaki pokušaj. */
  esirBroj?: string;
}

export interface OpcijeIzdavanja {
  vrsta?: Extract<VrstaRacuna, 'Normal' | 'Proforma' | 'Advance' | 'Training'>;
  transakcija?: Transakcija;
}

/** Interni opis dokumenta (koriste ga i refundacija, avansi, storno). */
export interface Nacrt {
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  referenca?: Referenca;
  /** Zadato mesto (refundacija, lanac): pravila se ne pitaju. */
  mestoId?: string;
  stampa?: Stampa;
  originalId?: string;
  lanacId?: string;
  razlogStorna?: string;
  /** Lanac porudžbine pri rutiranju (avans i konačni na istom mestu). */
  lanac?: AvansniLanac;
  /** Gotov račun (izveden iz originala): sastavljanje se preskače. */
  pripremljen?: PripremljenRacun;
  refundiraneStavke?: StavkaRefundacije[];
  potpisKupca?: boolean;
  ulogaULancu?: ZapisRacuna['ulogaULancu'];
  /** Ne šalje se PFR-u: zapis odmah ide za pregled sa ovim razlozima. */
  zaustavi?: RazlogZaPregled[];
  /** Refundacija ili storno duplikata: bez vraćanja robe na stanje. */
  bezZaliha?: boolean;
  ispravljaDuplikat?: string;
  /** Konačni posle avansa: plaćanja zahteva pokrivaju samo ostatak. */
  avans?: PlacenoAvansom;
}

/** Šta kad je prodaju već zauzeo zapis pod drugim ključem. */
interface PravilaProdaje {
  /** Sme li, uz već izdat `y`, još jedan dokument iste vrste (druga rata, paket, delimična refundacija). */
  smeDalje?: (y: ZapisRacuna) => boolean;
  /** Vraća se postojeći zapis (podrazumevano), ili greška. */
  vrati?: (y: ZapisRacuna) => boolean;
}

type ZauzetaProdaja = { id: string; zapis?: ZapisRacuna } | { tudji: ZapisRacuna };

/** Zbirni odgovor na GET po svim pokušajima. NADJEN ima prednost, pa TUDJI, pa NEJASNO. */
interface ProveraSvih {
  klasa: 'NADJEN' | 'TUDJI' | 'NEJASNO' | 'NE_POSTOJI';
  /** Naši računi (i već upisan na ovom zapisu); prvi je onaj sa očekivanim iznosom. */
  nadjeni: RezultatPFR[];
  /** Nađeni pod našim RequestId-em, ali sa drugim UID-om, vrstom ili transakcijom. */
  neodgovarajuci: RezultatPFR[];
  poruka: string;
  /** Neki GET nije dao odgovor. */
  nejasno?: string;
  /** Neki pokušaj ne može pouzdano da se proveri: nema starog sertifikata ili podataka o identitetu. */
  identitet: boolean;
  /** PFR nije prihvatio sertifikat ili PAK pri GET-u. */
  odbijen: boolean;
  /** Neki GET nije stigao u roku pod bravom. */
  istekao: boolean;
}

/** `ne`: raniji dokumenti iste prodaje sigurno ne postoje kod PU. */
type RanijiNalaz = 'ne' | 'nadjen' | 'neproveren';

/** Posle ovoliko se kasni račun upisuje i kad sledeće mesto prodaje ostane bez zapisa (pad posle rezervacije). */
const NAJDUZE_CEKANJE_MESTA_MS = 60 * 60_000;
const RAZLOG_RANIJI: RazlogZaPregled = {
  kod: 'raniji_neproveren',
  detalj: 'Raniji dokument za istu prodaju ne može da se proveri kod PU; zamena se ne šalje dok se ne proveri ili ne presudi.',
};

export interface IshodNaknadneProvere {
  /** Zapisi kojima je faza provere zatvorena. */
  provereno: number;
  /** Novonađeni računi kod PU. */
  nadjeno: number;
  nejasno: number;
}

export interface IshodOporavka {
  /** Zaglavljeni u slanju → provera kod PU. */
  naProveru: number;
  /** RECEIVED koji nikad nisu poslati → ponovo kroz pripremu. */
  nastavljeno: number;
  /** FISCALIZED kojima je dopunjen događaj i lanac. */
  dovrseno: number;
}

/** Uplata avansa (prva otvara lanac). */
export interface UplataAvansa {
  kljuc: string;
  prodavnica: string;
  kanal: ZahtevZaRacun['kanal'];
  lokacija?: string;
  porudzbina: string;
  vremeOdluke: Date;
  kasir: string;
  kupac?: Kupac;
  placanja: PlacanjeZahteva[];
  iznos: Para;
  /** Obavezno za ratu istog iznosa kao neka ranija (inače se vraća ranija). */
  deo?: string;
  /** PIM oznake stavki porudžbine; kad ih je više, specifikacija je obavezna. */
  oznakeStavki: PimOznaka[];
  /** Iznos po PIM oznaci; zbir = iznos. */
  specifikacija?: Partial<Record<PimOznaka, Para>>;
  ukupnoPorudzbine?: Para;
  napomena?: string;
  posTime?: Date;
}

export interface ZatvaranjeAvansa {
  /** Konačni račun (stavke robe, sva plaćanja); njegov ključ je osnova za podključeve. */
  zahtev: ZahtevZaRacun;
  /** Poslednji paket: zatvara tačan ostatak avansa po oznaci. */
  poslednji: boolean;
}

export interface PovracajAvansa {
  kljuc: string;
  kupac: Kupac;
  /** Bez iznosa: ceo ostatak. */
  poOznaci?: PoOznaci;
  placanja?: Placanje[];
  kasir?: string;
}

export interface OpcijeRefundacije {
  kljuc: string;
  /** Obavezan (PU): `šifra:broj`. */
  kupac: Kupac;
  /** Bez stavki: sav ostatak. */
  stavke?: StavkaRefundacije[];
  /** Obavezna kad je original plaćen na više načina, a refundacija nije cela. */
  placanja?: Placanje[];
  kasir?: string;
}

export interface IshodObrade {
  pokusano: number;
  izdato: number;
  jos: number;
}

export interface StanjeMesta {
  id: string;
  naziv: string;
  sistem: 'emost' | 'minimax';
  potpis: 'v-pfr' | 'l-pfr' | 'minimax';
  okruzenje?: 'proba' | 'produkcija';
  zakljucano: boolean;
  sertifikatIsticeZaDana?: number;
  /** Samo kad je tražena provera veze. */
  veza?: boolean;
}

/** Kodovi su stabilni; tekst daje e-most. */
export type Upozorenje =
  | { kod: 'sertifikat_istice' | 'sertifikat_istekao'; mestoId: string; dana: number }
  | { kod: 'mesto_zakljucano' | 'veza'; mestoId: string }
  | { kod: 'ceka_izdavanje' | 'za_pregled' | 'ishod_nepoznat'; broj: number };

export interface StanjeFiskalizacije {
  mesta: StanjeMesta[];
  cekaIzdavanje: number;
  zaPregled: number;
  ishodNepoznat: number;
  upozorenja: Upozorenje[];
}

const PODRAZUMEVANO_PONAVLJANJE = { pocetnoMs: 30_000, najviseMs: 60 * 60_000 };
const PODRAZUMEVANO_MIROVANJE_MS = 120_000;
const PODRAZUMEVANI_ROK_SLANJA_MS = 120_000;
const PODRAZUMEVANI_ROK_PROVERE_MS = 20_000;
/** Posle ovoliko od poslednjeg slanja „bez odgovora“ više nije prolazno: operater sme da presudi. */
const PRAG_ODLUKE_MS = 24 * 60 * 60_000;
const PODRAZUMEVANO_OGRANICENJE = { najvisePokusaja: 10, najvecaStarostMs: 2 * 60 * 60_000 };
/** Posle razrešenja se svi RequestId-evi pitaju ponovo: V-PFR može da potpiše i posle dva „ne postoji“. */
const NAKNADNE_PROVERE = [
  { dogadjaj: 'naknadna_15m', posleMs: 15 * 60_000, ponoviMs: 15 * 60_000 },
  { dogadjaj: 'naknadna_24h', posleMs: 24 * 60 * 60_000, ponoviMs: 60 * 60_000 },
] as const;
/**
 * Posle ovoliko od kraja slanja provera koja ne dobija odgovor diže alarm. Staje samo ako potpis nije moguć;
 * inače, i kad je operater potvrdio „ne postoji kod PU“, nastavlja se jednom dnevno.
 */
const NAJDUZE_NAKNADNE_MS = 7 * 24 * 60 * 60_000;
const SPORA_NAKNADNA_MS = 24 * 60 * 60_000;
/** GET koji nije stigao u roku pod bravom: uvek prolazno. */
const ROK_ISTEKAO: IshodProvere = { klasa: 'NEJASNO', poruka: 'rok za proveru pod bravom je istekao' };
/** Oznaka faze naknadne provere koja je zatvorena bez odgovora PFR-a. */
const BEZ_ODGOVORA = 'bez odgovora';
const razlogStornaPosleOdluke = (pfrBroj: string): RazlogZaPregled => ({
  kod: 'potreban_storno',
  detalj: `Operater je potvrdio da račun ne postoji kod PU, a nađen je (${pfrBroj}); potreban storno.`,
});
const PORUKA_ZAUZETO =
  'Za ovu porudžbinu već postoji dokument drugog sadržaja; za drugi paket ili ratu navedite `deo` (uz nov ključ), a pogrešan račun prvo stornirajte.';
const RAZLOG_OGRANICENJA: RazlogZaPregled = {
  kod: 'ogranicenje_ponavljanja',
  detalj: 'Previše pokušaja ili je zahtev prestar; ne šalje se ponovo. Proveriti kod PU pa otkazati.',
};
/** Kodovi koje konektor baca sigurno pre slanja; sve ostalo je nepoznat ishod. */
const ODBIJEN_PRE_SLANJA: readonly string[] = ['LPFR_USKORO', 'NEPOZNATO_MESTO'];

/** Rezultat PFR-a uz ESIR broj pokušaja koji ga je dao; broj ide na zapis, ne u `rezultat`. */
type RezultatSaEsir = RezultatPFR & { esirBroj?: string };
const uzEsirBroj = (r: RezultatPFR, esirBroj: string | undefined): RezultatSaEsir => (esirBroj === undefined ? r : { ...r, esirBroj });

/** Srce jezgra: idempotentno izdavanje, stanja, ponavljanje, provera kod PU, outbox. */
export class FiscalService {
  protected readonly o: OpcijeServisa;
  protected readonly poslovi = new PosloviUToku();
  protected readonly brava = new Brava();

  constructor(o: OpcijeServisa) {
    this.o = o;
  }

  /** Promet (ili predračun, avans) po pravilima. Isti ključ i isto telo → isti zapis, bez novog poziva PFR-a. */
  izdaj(ulaz: ZahtevZaRacun, opcije: OpcijeIzdavanja = {}): Promise<ZapisRacuna> {
    const zahtev = this.normalizovan(ulaz);
    const n: Nacrt = { vrsta: opcije.vrsta ?? 'Normal', transakcija: opcije.transakcija ?? 'Sale' };
    // Kao kod `dodajUplatu`: drugi sadržaj posle izdate uplate avansa je sledeća uplata.
    const prodaja: PravilaProdaje =
      n.vrsta === 'Advance' && n.transakcija === 'Sale' ? { smeDalje: (y) => !istiSadrzaj(y.zahtev, zahtev) } : {};
    return this.obradi(zahtev, n, undefined, prodaja);
  }

  /** Zajednički tok za sve dokumente. Rezervacija ključa i prodaje je pre svakog poziva PFR-a. */
  protected obradi(ulaz: ZahtevZaRacun, n: Nacrt, osnovaHesa?: unknown, prodaja: PravilaProdaje = {}): Promise<ZapisRacuna> {
    const zahtev = this.normalizovan(ulaz);
    const kljuc = zahtev.kljucIdempotentnosti;
    const { lanac: _lanac, ...nacrtZaHes } = n;
    // `ponovnoIzdavanje` je potvrda, ne sadržaj: isti ključ sme da se ponovi sa njom posle odbijanja.
    const { ponovnoIzdavanje: _potvrda, ...sadrzaj } = zahtev;
    const hes = hesTela(osnovaHesa ?? { zahtev: sadrzaj, nacrt: nacrtZaHes });
    return this.poslovi.pokreni(this.uMapi(kljuc), hes, async () => {
      const noviId = noviIdZapisa();
      const rez = await this.o.skladiste.rezervisiKljuc(kljuc, hes, noviId);
      // Ključ rezervisan bez upisanog zapisa ništa nije poslao (npr. odbijen `PRODAJA_NA_PROVERI`): ponovljen
      // zahtev sme da nosi drugo vreme odluke ili ispravljeno telo.
      if (!rez.nov && rez.hesTela !== hes && (await this.o.skladiste.procitaj(rez.zapisId))) {
        throw new FiskalnaGreska('KLJUC_DRUGO_TELO', 'Isti ključ je već upotrebljen za drugi zahtev.', { kljuc });
      }
      let id = rez.nov ? noviId : rez.zapisId;
      let postojeci = await this.procitaj(id);
      // Zapis pod ovim id-om mogao je posle pada da preuzme drugi ključ: on se samo vraća, ne obrađuje.
      if (postojeci && postojeci.kljuc !== kljuc) return this.tudjiZapis(postojeci, zahtev, prodaja);
      try {
        if (!postojeci) {
          // Nov zahtev, ili je pad ostavio ključ bez zapisa (tada ništa nije poslato). Rezervacija prodaje i
          // upis zapisa su pod istom bravom kao kasni nalazi te prodaje; slanje je van nje.
          let nov: ZapisRacuna | undefined;
          let tudji: ZapisRacuna | undefined;
          try {
            tudji = await this.podBravomProdaje(zahtev.porudzbina, async () => {
              const p = await this.zauzmiProdaju(zahtev, n, id, prodaja);
              if ('tudji' in p) return p.tudji;
              id = p.id;
              postojeci = p.zapis;
              if (!postojeci) nov = await this.noviZapis(id, zahtev, n, hes);
              return undefined;
            });
          } catch (e) {
            // Zapis je upisan, a brava nije izdržala: označava se i ne šalje bez nove provere.
            if (nov && jeFiskalnaGreska(e, 'BRAVA_IZGUBLJENA')) await this.oznaciIzgubljenuBravu(nov);
            throw e;
          }
          if (tudji) return this.tudjiZapis(tudji, zahtev, prodaja);
          if (nov) return await this.pripremiIPosalji(nov, zahtev, n);
          if (!postojeci) throw new FiskalnaGreska('U_OBRADI', 'Zahtev se upravo obrađuje.', { kljuc });
        }
        if (postojeci.stanje === 'ZA_PREGLED') {
          // Ništa nije poslato PFR-u: posle ispravke podešavanja sme ponovo kroz pripremu.
          const z = await this.upisi(prelaz(postojeci, 'RECEIVED', this.o.sat.sad(), 'ponovna_priprema', { razlozi: [] }));
          return await this.prvoSlanjePonovo(z, zahtev, n);
        }
        // RECEIVED bez ijednog slanja: prekinut posao, nastavlja se po sačuvanom (uključujući zabranu slanja).
        if (postojeci.stanje === 'RECEIVED' && postojeci.pokusaji === 0) {
          return await this.prvoSlanjePonovo(postojeci, postojeci.zahtev ?? zahtev, await this.nacrtIzZapisa(postojeci));
        }
        return postojeci;
      } catch (e) {
        // Isti zapis obrađuje drugi proces (CAS); on jedini sme da šalje.
        if (jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')) {
          const z = await this.procitaj(id);
          if (z) return z.kljuc === kljuc ? z : this.tudjiZapis(z, zahtev, prodaja);
        }
        throw e;
      }
    });
  }

  /** Ako ni oznaka ne može da se upiše, ništa se ne gubi: svako nastavljanje ionako proverava prodaju ponovo. */
  private async oznaciIzgubljenuBravu(z: ZapisRacuna): Promise<void> {
    try {
      await this.azuriraj(z, 'brava_izgubljena', {
        razlozi: dodajRazlog(z.razlozi, { kod: 'brava_izgubljena', detalj: 'Veza sa bazom je pukla pod bravom; prodaja se proverava ponovo pre slanja.' }),
      });
    } catch (e) {
      this.o.log.warn('fiskal: oznaka izgubljene brave nije upisana', { zapis: z.id, greska: e instanceof Error ? e.message : 'nepoznata' });
    }
  }

  /**
   * Prvo slanje zapisa koji nije poslat u istom potezu kad je upisan (pad, izgubljena brava, ispravljeno
   * podešavanje): pod novom bravom se ponovo proverava da prodaju u međuvremenu nije dobio drugi zapis.
   */
  private async prvoSlanjePonovo(z: ZapisRacuna, zahtev: ZahtevZaRacun, n: Nacrt): Promise<ZapisRacuna> {
    const ishod = await this.podBravomProdaje(z.porudzbina, async (): Promise<{ gotov: ZapisRacuna } | { salji: ZapisRacuna }> => {
      const raniji = await this.ranijiSprecavaSlanje(z);
      const u = (await this.procitaj(z.id)) ?? z;
      if (u.stanje !== 'RECEIVED') return { gotov: u };
      if (raniji === 'neproveren') {
        throw new FiskalnaGreska('PRODAJA_NA_PROVERI', 'Raniji dokument za ovu porudžbinu još nije proveren kod PU; ponovite kasnije.', this.detaljiNosioca(u));
      }
      const zauzeo =
        (await this.drugiNosioci(u)).some((y) => (nerazresen(y) && y.pokusaji > 0) || y.razlozi.some((r) => r.kod === 'duplikat_kod_pu')) ||
        (await this.vazeciDuplikati(u)).length > 0;
      if (zauzeo) {
        return { gotov: await this.upisi(prelaz(u, 'OTKAZAN', this.o.sat.sad(), 'zamenjen', {}, 'prodaju drži drugi zapis')) };
      }
      if (!u.razlozi.some((r) => r.kod === 'brava_izgubljena')) return { salji: u };
      return { salji: await this.azuriraj(u, 'brava_proverena', { razlozi: u.razlozi.filter((r) => r.kod !== 'brava_izgubljena') }) };
    });
    return 'gotov' in ishod ? ishod.gotov : this.pripremiIPosalji(ishod.salji, zahtev, n);
  }

  /** Prodaju drži zapis pod drugim ključem: vraća se on, ili greška kad bi to zavaralo pozivaoca. */
  private tudjiZapis(y: ZapisRacuna, zahtev: ZahtevZaRacun, pravila: PravilaProdaje): ZapisRacuna {
    const detalji = this.detaljiNosioca(y);
    if (pravila.vrati) {
      if (!pravila.vrati(y)) {
        throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Prethodni dokument za istu prodaju nije završen ili je već izdat.', detalji);
      }
    } else if (!istiSadrzaj(y.zahtev, zahtev)) {
      throw new FiskalnaGreska('PRODAJA_ZAUZETA', PORUKA_ZAUZETO, detalji);
    }
    return y;
  }

  private get org(): string {
    return this.o.organizationId ?? '';
  }

  private normalizovan(z: ZahtevZaRacun): ZahtevZaRacun {
    return z.porudzbina ? { ...z, porudzbina: normalizujPorudzbinu(z.porudzbina) } : z;
  }

  private detaljiNosioca(y: ZapisRacuna): Record<string, unknown> {
    return { porudzbina: y.porudzbina, kljuc: y.kljuc, zapisId: y.id, stanje: y.stanje, ...(y.rezultat ? { pfrBroj: y.rezultat.pfrBroj } : {}) };
  }

  /** Brava skladišta (svi procesi), a bez nje u memoriji. Ne ugnežđuje se. */
  private podBravom<T>(predmet: string, posao: () => Promise<T>): Promise<T> {
    return this.o.skladiste.zakljucano ? this.o.skladiste.zakljucano(predmet, posao) : this.brava.uRedu(this.uMapi(predmet), posao);
  }

  /** Rezervacija prodaje, upis zapisa i primena kasnih nalaza iste porudžbine idu jedno za drugim. */
  private podBravomProdaje<T>(porudzbina: string, posao: () => Promise<T>): Promise<T> {
    return porudzbina ? this.podBravom(`prodaja:${porudzbina}`, posao) : posao();
  }

  /** Ključ za mape u memoriji: uvek sa organizacijom. */
  private uMapi(kljuc: string): string {
    return `${this.org}:${kljuc}`;
  }

  private nas(z: ZapisRacuna | undefined): ZapisRacuna | undefined {
    const tudj = z?.organizationId !== undefined && this.o.organizationId !== undefined && z.organizationId !== this.o.organizationId;
    return tudj ? undefined : z;
  }

  private async procitaj(id: string): Promise<ZapisRacuna | undefined> {
    return this.nas(await this.o.skladiste.procitaj(id));
  }

  private async poKljucu(kljuc: string): Promise<ZapisRacuna | undefined> {
    return this.nas(await this.o.skladiste.poKljucu(kljuc));
  }

  /** Podešavanje bez mesta drugih organizacija. */
  private async podesavanje(): Promise<Podesavanje> {
    const p = await this.o.podesavanje();
    const org = this.o.organizationId;
    if (org === undefined) return p;
    return { ...p, mesta: p.mesta.filter((m) => m.organizationId === undefined || m.organizationId === org) };
  }

  private get mirovanje(): number {
    return this.o.mirovanjeMs ?? PODRAZUMEVANO_MIROVANJE_MS;
  }

  private jeMirovanjeProslo(z: ZapisRacuna, sad: Date): boolean {
    const kraj = krajSlanja(z);
    return kraj === undefined || sad.getTime() >= kraj + this.mirovanje;
  }

  private prekoracenoPonavljanje(z: ZapisRacuna, sad: Date): boolean {
    const o = { ...PODRAZUMEVANO_OGRANICENJE, ...this.o.ogranicenja };
    const prvi = z.pokusajiSlanja?.[0]?.pocetak ?? z.kreiran;
    return z.pokusaji > 0 && (z.pokusaji >= o.najvisePokusaja || sad.getTime() - prvi.getTime() >= o.najvecaStarostMs);
  }

  /**
   * Atomično vezuje prodaju za `zapisId` (preko `rezervisiKljuc`). Mesto se oslobađa kad je nosilac
   * odbijen, otkazan ili potpuno refundiran (nova generacija), a sledeće mesto se otvara samo kad to
   * pravila dozvole. Odbijen ili otkazan sa mogućim potpisom se pre toga proverava kod PU.
   */
  private async zauzmiProdaju(zahtev: ZahtevZaRacun, n: Nacrt, zapisId: string, pravila: PravilaProdaje): Promise<ZauzetaProdaja> {
    const osnova = kljucProdaje(this.org, zahtev, n);
    if (!osnova) return { id: zapisId };
    let mesto = 0;
    let generacija = 0;
    for (;;) {
      const r = await this.o.skladiste.rezervisiKljuc(`${osnova}#${mesto}.${generacija}`, osnova, zapisId);
      if (r.nov || r.zapisId === zapisId) return { id: zapisId };
      const y = await this.procitaj(r.zapisId);
      // Rezervisano, a zapisa nema (pad ili upravo nastaje): isti id, pa INSERT propušta samo jednog.
      if (!y) return { id: r.zapisId };
      if (y.kljuc === zahtev.kljucIdempotentnosti) return { id: y.id, zapis: y };
      if (oslobodjen(y) || (await this.potpunoRefundiran(y))) {
        // Isti sadržaj posle pune refundacije je nov račun samo na izričit zahtev (ili kao `deo`).
        if (
          !oslobodjen(y) && !pravila.vrati && !y.ulogaULancu && !zahtev.deo && !zahtev.ponovnoIzdavanje &&
          n.transakcija === 'Sale' && n.vrsta !== 'Advance' && istiSadrzaj(y.zahtev, zahtev)
        ) {
          for (const x of await this.drugiNosioci(y)) if (!(await this.potpunoRefundiran(x))) return { tudji: x };
          const vazeci = await this.vazeciDuplikat(y);
          if (vazeci) return { tudji: vazeci };
          throw new FiskalnaGreska(
            'PRODAJA_ZAUZETA',
            'Ova prodaja je izdata pa potpuno refundirana; za nov račun izričito tražite ponovno izdavanje (`ponovnoIzdavanje`) ili navedite `deo`.',
            this.detaljiNosioca(y),
          );
        }
        // Pre nove generacije GET po svim RequestId-evima (osim kad je operater već presudio).
        // Završena naknadna provera se ne ponavlja: prolazna smetnja ne sme da zaustavi proverenu prodaju.
        const naknadna = oslobodjen(y) && !y.odluka && trebaNaknadnuProveru(y) ? await this.stanjeNaknadne(y) : 'zavrsena';
        if (naknadna !== 'zavrsena') {
          const { mesto: m, prov } = await this.mestoZapisa(y);
          // Rok je po generaciji: spore provere starijih ne troše vreme sledećoj.
          const p = await this.proveriSve(y, m, prov, this.rokPodBravom());
          if (p.klasa === 'NADJEN') {
            let u = y;
            for (const rez of p.nadjeni) u = await this.kasniRacun(u, rez);
            if (!oslobodjen(u)) continue;
            // Račun postoji, a prodaju drži noviji zapis (ili duplikat): nikad nova generacija naslepo.
            const nosilac = (await this.drugiNosioci(u))[0] ?? (await this.vazeciDuplikat(u));
            if (nosilac) return { tudji: nosilac };
            throw new FiskalnaGreska('PRODAJA_NA_PROVERI', 'Raniji dokument za ovu porudžbinu je kod PU i još se upisuje; ponovite kasnije.', this.detaljiNosioca(u));
          } else if (p.klasa !== 'NE_POSTOJI') {
            const prepreka = this.trajnaPrepreka(y, p, naknadna === 'pala');
            if (prepreka) {
              const u = await this.upozoriOperatera(y, prepreka);
              throw new FiskalnaGreska(
                'PRODAJA_BLOKIRANA',
                'Raniji dokument za ovu porudžbinu ne može da se proveri kod PU; potrebna je odluka operatera. Ponavljanje ne pomaže.',
                this.detaljiNosioca(u),
              );
            }
            throw new FiskalnaGreska('PRODAJA_NA_PROVERI', 'Raniji dokument za ovu porudžbinu još nije proveren kod PU; ponovite kasnije.', this.detaljiNosioca(y));
          }
        }
        // Drugi račun kod PU za istu prodaju i dalje važi: prodaja nije slobodna.
        const duplikat = y.pokusaji > 0 ? await this.vazeciDuplikat(y) : undefined;
        if (duplikat) return { tudji: (await this.drugiNosioci(y))[0] ?? duplikat };
        generacija++;
      } else if (nikadPoslat(y)) {
        // Ništa nije otišlo PFR-u: stari zapis se gasi da ga njegov ključ ne bi kasnije poslao.
        try {
          await this.upisi(prelaz(y, 'OTKAZAN', this.o.sat.sad(), 'zamenjen', {}, `zamenjen ključem ${zahtev.kljucIdempotentnosti}`));
        } catch (e) {
          if (!jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')) throw e;
        }
      } else if (y.stanje === 'FISCALIZED' && !zahtev.deo && pravila.smeDalje?.(y)) {
        mesto++;
        generacija = 0;
      } else {
        return { tudji: y };
      }
    }
  }

  /** Izdata prodaja kojoj su izdate refundacije (ili storno) vratile sve količine. */
  private async potpunoRefundiran(z: ZapisRacuna): Promise<boolean> {
    if (z.stanje !== 'FISCALIZED' || z.transakcija !== 'Sale' || !z.pripremljen) return false;
    const vraceno = vecRefundirano(
      (await this.o.skladiste.poOriginalu(z.id)).filter(
        (r) => r.transakcija === 'Refund' && r.vrsta !== 'Copy' && r.stanje === 'FISCALIZED' && r.duplikatOd === undefined,
      ),
    );
    return z.pripremljen.stavke.every((s, i) => (vraceno.get(i) ?? 0) >= s.kolicina);
  }

  /** Svi naši zapisi iste porudžbine. */
  private async zapisiPorudzbine(porudzbina: string): Promise<ZapisRacuna[]> {
    const svi = this.o.skladiste.poPorudzbini
      ? await this.o.skladiste.poPorudzbini(porudzbina)
      : (await this.o.skladiste.pretrazi({ tekst: porudzbina }, { od: 0, broj: Number.MAX_SAFE_INTEGER })).zapisi;
    return svi.filter((z) => z.porudzbina === porudzbina && this.nas(z));
  }

  /** Duplikat koji je ispravljen: refundirana prodaja, odnosno izdata obrnuta transakcija za refundaciju. */
  private async ponisten(d: ZapisRacuna): Promise<boolean> {
    if (d.vrsta === 'Copy' || d.vrsta === 'Proforma') return true;
    if (d.transakcija === 'Sale') return this.potpunoRefundiran(d);
    return (await this.o.skladiste.poOriginalu(d.id)).some(
      (c) => c.transakcija === 'Sale' && c.vrsta !== 'Copy' && c.stanje === 'FISCALIZED' && c.duplikatOd === undefined,
    );
  }

  /** Neispravljeni duplikati iste prodaje: i oni vezani za raniji (odbijen ili otkazan) zapis te prodaje. */
  private async vazeciDuplikati(z: ZapisRacuna): Promise<ZapisRacuna[]> {
    const ids = new Set([z.id, ...(await this.zapisiProdaje(z)).map((y) => y.id)]);
    const svi: ZapisRacuna[] = [];
    for (const d of await this.zapisiPorudzbine(z.porudzbina)) {
      if (d.id !== z.id && d.duplikatOd !== undefined && ids.has(d.duplikatOd) && !(await this.ponisten(d))) svi.push(d);
    }
    return svi;
  }

  private async vazeciDuplikat(z: ZapisRacuna): Promise<ZapisRacuna | undefined> {
    return (await this.vazeciDuplikati(z))[0];
  }

  private postojiDuplikat(duplikati: ZapisRacuna[]): FiskalnaGreska {
    return new FiskalnaGreska('POSTOJI_DUPLIKAT', 'Kod PU postoji još jedan račun za isto (duplikat); prvo stornirajte duplikat.', {
      duplikati: duplikati.map((d) => ({ zapisId: d.id, pfrBroj: d.rezultat?.pfrBroj })),
    });
  }

  /** Ostali zapisi (bez duplikata) iste prodaje kao `z`, pod bilo kojim ključem. */
  private async zapisiProdaje(z: ZapisRacuna): Promise<ZapisRacuna[]> {
    if (z.vrsta === 'Copy' || z.vrsta === 'Proforma' || !z.porudzbina) return [];
    // Avansne uplate, paketi i refundacije: više njih je legitimno, ista prodaja je samo isti sadržaj.
    const poSadrzaju = z.vrsta === 'Advance' || z.transakcija === 'Refund' || z.ulogaULancu === 'konacni';
    const povracajAvansa = z.vrsta === 'Advance' && z.transakcija === 'Refund';
    return (await this.zapisiPorudzbine(z.porudzbina)).filter(
      (y) =>
        y.id !== z.id &&
        y.duplikatOd === undefined &&
        // Obuka nije promet: ima svoj ključ prodaje i ne zauzima pravu prodaju (ni obrnuto).
        y.vrsta === z.vrsta &&
        y.transakcija === z.transakcija &&
        y.originalId === z.originalId &&
        (povracajAvansa || y.prodavnica === z.prodavnica) &&
        (y.deo ?? '') === (z.deo ?? '') &&
        (!poSadrzaju || (z.zahtev !== undefined && istiSadrzaj(y.zahtev, z.zahtev))),
    );
  }

  /** Zapisi koji sada drže prodaju (noviji ključ posle odbijanja ili otkazivanja). */
  private async drugiNosioci(z: ZapisRacuna): Promise<ZapisRacuna[]> {
    return (await this.zapisiProdaje(z)).filter((y) => !oslobodjen(y));
  }

  /**
   * Pre ponovnog slanja: odbijen ili otkazan zapis iste prodaje možda je ipak izdat. Tada se račun upisuje
   * njemu, a `z` se gasi (`nadjen`). `neproveren`: ne zna se, pa `z` ne sme da se šalje.
   */
  private async ranijiSprecavaSlanje(z: ZapisRacuna): Promise<RanijiNalaz> {
    let nalaz: RanijiNalaz = 'ne';
    for (const a of await this.zapisiProdaje(z)) {
      if (!oslobodjen(a) || a.odluka || !trebaNaknadnuProveru(a)) continue;
      const naknadna = await this.stanjeNaknadne(a);
      if (naknadna === 'zavrsena') continue;
      const { mesto, prov } = await this.mestoZapisa(a);
      const p = await this.proveriSve(a, mesto, prov, this.rokPodBravom());
      if (p.klasa === 'NE_POSTOJI') continue;
      if (!p.nadjeni.length) {
        const prepreka = this.trajnaPrepreka(a, p, naknadna === 'pala');
        if (prepreka) await this.upozoriOperatera(a, prepreka);
        nalaz = 'neproveren';
        continue;
      }
      let u = a;
      for (const rez of p.nadjeni) u = await this.kasniRacun(u, rez);
      return 'nadjen';
    }
    return nalaz;
  }

  private cekaRaniji(z: ZapisRacuna): boolean {
    return z.stanje === 'RECONCILING' && z.razlozi.some((r) => r.kod === 'raniji_neproveren');
  }

  /** Zamena čiji raniji dokument ne može da se proveri: vidljiva je (RECONCILING i alarm), a ne tiho na čekanju. */
  private async zadrziZamenu(z: ZapisRacuna): Promise<ZapisRacuna> {
    const sad = this.o.sat.sad();
    const r = await this.upisi(
      prelaz(z, 'RECONCILING', sad, 'raniji_neproveren', {
        razlozi: dodajRazlog(z.razlozi, RAZLOG_RANIJI),
        sledeciPokusaj: new Date(sad.getTime() + Math.max(this.odlaganje(1), this.mirovanje)),
      }),
    );
    this.alarm('raniji_neproveren', r);
    await this.objaviGresku(r);
    return r;
  }

  /** Ponovna provera ranijih dokumenata za zadržanu zamenu: sa razmacima, uz ograničenje i alarm. */
  private async proveriRanije(id: string): Promise<ZapisRacuna | undefined> {
    const z = await this.procitaj(id);
    const sad = this.o.sat.sad();
    if (!z || !this.cekaRaniji(z) || (z.sledeciPokusaj && z.sledeciPokusaj.getTime() > sad.getTime())) return z;
    const nalaz = await this.podBravomProdaje(z.porudzbina, () => this.ranijiSprecavaSlanje(z));
    const u = await this.procitaj(id);
    if (!u || !this.cekaRaniji(u)) return u;
    if (nalaz === 'ne') {
      // Dalje važe uobičajena pravila za NOT_FISCALIZED, uključujući ograničenje starosti i broja pokušaja.
      return this.upisi(
        prelaz(u, 'NOT_FISCALIZED', sad, 'raniji_proveren', {
          razlozi: u.razlozi.filter((r) => r.kod !== 'raniji_neproveren'),
          sledeciPokusaj: sad,
        }),
      );
    }
    const provere = (await this.o.skladiste.tok(id)).filter((t) => t.dogadjaj === 'raniji_neproveren').length;
    const o = { ...PODRAZUMEVANO_OGRANICENJE, ...this.o.ogranicenja };
    const prvi = u.pokusajiSlanja?.[0]?.pocetak ?? u.kreiran;
    const granica =
      (provere >= o.najvisePokusaja || sad.getTime() - prvi.getTime() >= o.najvecaStarostMs) &&
      !u.razlozi.some((r) => r.kod === 'ogranicenje_ponavljanja');
    const r = await this.azuriraj(u, 'raniji_neproveren', {
      sledeciPokusaj: new Date(sad.getTime() + Math.max(this.odlaganje(provere + 1), this.mirovanje)),
      ...(granica ? { razlozi: dodajRazlog(u.razlozi, RAZLOG_OGRANICENJA) } : {}),
    });
    if (granica) {
      this.alarm('ogranicenje_ponavljanja', r);
      await this.objaviGresku(r);
    }
    return r;
  }

  private async noviZapis(id: string, zahtev: ZahtevZaRacun, n: Nacrt, hes: string): Promise<ZapisRacuna> {
    const sad = this.o.sat.sad();
    const kljuc = zahtev.kljucIdempotentnosti;
    const z: ZapisRacuna = {
      id,
      ...(this.o.organizationId !== undefined ? { organizationId: this.o.organizationId } : {}),
      kljuc,
      hesTela: hes,
      requestId: requestIdZaPokusaj(this.org, '', kljuc, id, 0),
      provajder: 'emost',
      vrsta: n.vrsta,
      transakcija: n.transakcija,
      prodavnica: zahtev.prodavnica,
      kanal: zahtev.kanal,
      porudzbina: zahtev.porudzbina,
      kasir: zahtev.kasir,
      stanje: 'RECEIVED',
      razlozi: [],
      pokusaji: 0,
      zahtev,
      kreiran: sad,
      azuriran: sad,
      verzija: 1,
    };
    if (zahtev.deo !== undefined) z.deo = zahtev.deo;
    if (zahtev.lokacija !== undefined) z.lokacija = zahtev.lokacija;
    if (n.originalId !== undefined) z.originalId = n.originalId;
    if (n.lanacId !== undefined) z.lanacId = n.lanacId;
    if (n.razlogStorna !== undefined) z.razlogStorna = n.razlogStorna;
    if (n.referenca !== undefined) z.referenca = n.referenca;
    if (n.refundiraneStavke !== undefined) z.refundiraneStavke = n.refundiraneStavke;
    if (n.potpisKupca) z.potpisKupca = true;
    if (n.bezZaliha) z.bezZaliha = true;
    if (n.ispravljaDuplikat !== undefined) z.ispravljaDuplikat = n.ispravljaDuplikat;
    if (n.avans !== undefined) z.avans = n.avans;
    if (n.ulogaULancu !== undefined) z.ulogaULancu = n.ulogaULancu;
    // Sve što treba da se posao nastavi posle pada.
    if (n.zaustavi?.length) z.zaustavi = n.zaustavi;
    if (n.mestoId !== undefined) z.fiskalnoMestoId = n.mestoId;
    if (n.pripremljen !== undefined) {
      z.pripremljen = n.pripremljen;
      z.ukupno = n.pripremljen.ukupno;
      if (n.stampa !== undefined) z.stampa = n.stampa;
    }
    await this.o.skladiste.sacuvaj(z, [{ zapisId: id, vreme: sad, dogadjaj: 'primljen', uStanje: 'RECEIVED' }]);
    return z;
  }

  /** Nacrt iz sačuvanog zapisa (oporavak posle pada). */
  private async nacrtIzZapisa(z: ZapisRacuna): Promise<Nacrt> {
    const n: Nacrt = { vrsta: z.vrsta, transakcija: z.transakcija };
    if (z.referenca) n.referenca = z.referenca;
    if (z.fiskalnoMestoId !== undefined) n.mestoId = z.fiskalnoMestoId;
    if (z.stampa !== undefined) n.stampa = z.stampa;
    if (z.pripremljen) n.pripremljen = z.pripremljen;
    if (z.zaustavi) n.zaustavi = z.zaustavi;
    if (z.avans) n.avans = z.avans;
    if (z.lanacId !== undefined) {
      const l = await this.o.skladiste.lanac(z.lanacId);
      if (l) n.lanac = l;
    }
    return n;
  }

  private async pripremiIPosalji(z: ZapisRacuna, zahtev: ZahtevZaRacun, n: Nacrt): Promise<ZapisRacuna> {
    if (n.zaustavi?.length) {
      const mestoId = n.mestoId ?? n.lanac?.fiskalnoMestoId;
      return this.zaPregled(z, n.zaustavi, mestoId !== undefined ? { fiskalnoMestoId: mestoId } : {});
    }
    const p = await this.podesavanje();
    const sad = this.o.sat.sad();

    // 1. Fiskalno mesto
    let mesto: FiskalnoMesto;
    let stampa: Stampa;
    if (n.mestoId !== undefined) {
      const m = p.mesta.find((x) => x.id === n.mestoId);
      if (!m) return this.zaPregled(z, [{ kod: 'nema_pravila', detalj: 'Fiskalno mesto originalnog dokumenta više ne postoji.' }]);
      if (jeZakljucano(m, p.resenjePU)) {
        return this.zaPregled(z, [{ kod: 'mesto_zakljucano', detalj: `„${m.naziv}“ je u produkciji bez rešenja PU.` }]);
      }
      mesto = m;
      stampa = n.stampa ?? 'a4';
    } else {
      const r = izaberiFiskalnoMesto(
        { prodavnica: zahtev.prodavnica, kanal: zahtev.kanal, ...(zahtev.lokacija !== undefined ? { lokacija: zahtev.lokacija } : {}), vrstaRacuna: n.vrsta, vremeOdluke: zahtev.vremeOdluke },
        p.pravila,
        p.mesta,
        p.resenjePU,
        n.lanac,
      );
      if (!r.ok) return this.zaPregled(z, [r.razlog]);
      mesto = r.mesto;
      stampa = r.stampa;
    }

    // 2. Provere mesta
    if (mesto.sistem === 'emost' && mesto.sertifikatVaziDo && mesto.sertifikatVaziDo.getTime() <= sad.getTime()) {
      return this.zaPregled(z, [{ kod: 'sertifikat_istekao', detalj: `Sertifikat za „${mesto.naziv}“ je istekao.` }], { fiskalnoMestoId: mesto.id });
    }
    const prov = this.provajder(mesto);
    if (!prov) {
      return this.zaPregled(z, [{ kod: 'nema_pravila', detalj: `Izdavanje kroz Minimax nije povezano („${mesto.naziv}“).` }], {
        fiskalnoMestoId: mesto.id,
        provajder: mesto.sistem,
      });
    }

    // 3. Sastavljanje (izvedeni dokumenti ga već imaju)
    const opcije: OpcijeSastavljanja = { vrsta: n.vrsta, transakcija: n.transakcija };
    if (n.referenca) opcije.referenca = n.referenca;
    if (n.avans) opcije.avans = n.avans;
    let pr;
    try {
      pr = n.pripremljen ? { ok: true as const, racun: n.pripremljen } : await prov.pripremi(zahtev, mesto, p.tabele, opcije);
    } catch (e) {
      const razlog: RazlogZaPregled = jeFiskalnaGreska(e)
        ? { kod: 'neispravan_zahtev', detalj: e.message }
        : { kod: 'pfr_nedostupan', detalj: 'Poreske stope nisu dostupne (PFR ne odgovara).' };
      // TODO(e-most): automatsko ponavljanje pripreme kad PFR nije dostupan.
      return this.zaPregled(z, [razlog], { fiskalnoMestoId: mesto.id, provajder: mesto.sistem });
    }
    if (!pr.ok) return this.zaPregled(z, pr.razlozi, { fiskalnoMestoId: mesto.id, provajder: mesto.sistem });

    const pripremljen: PripremljenRacun = pr.racun;
    z = await this.azuriraj(z, 'pripremljen', {
      fiskalnoMestoId: mesto.id,
      provajder: mesto.sistem,
      stampa,
      potpis: mesto.sistem === 'emost' ? mesto.pfr : 'minimax',
      pripremljen,
      ukupno: pripremljen.ukupno,
      vrsta: pripremljen.vrsta,
    });
    return this.posalji(z, mesto, prov);
  }

  protected provajder(mesto: FiskalnoMesto): FiscalProvider | undefined {
    return mesto.sistem === 'emost' ? this.o.emost : this.o.minimax;
  }

  private async identitet(prov: FiscalProvider, mesto: FiskalnoMesto): Promise<IdentitetPfr | undefined> {
    try {
      return await prov.identitet?.(mesto);
    } catch {
      return undefined;
    }
  }

  /** Jedno slanje PFR-u sa novim RequestId-em; pokušaj se upisuje pre poziva; stanje po klasi ishoda. */
  private async posalji(z: ZapisRacuna, mesto: FiskalnoMesto, prov: FiscalProvider): Promise<ZapisRacuna> {
    if (!z.pripremljen || !z.zahtev) throw new FiskalnaGreska('NEDOZVOLJEN_PRELAZ', `Zapis ${z.id} nema pripremljen račun.`);
    const pripremljen = z.pripremljen;
    const identitet = await this.identitet(prov, mesto);
    const pocetak = this.o.sat.sad();
    // Zapis od pre liste pokušaja: njegov RequestId ostaje kao pokušaj 0, da se i dalje proverava.
    const raniji = z.pokusajiSlanja ?? (z.pokusaji > 0 ? [{ broj: 0, requestId: z.requestId, pocetak: z.kreiran, rokMs: 0, kraj: z.azuriran }] : []);
    const broj = Math.max(z.pokusaji, ...raniji.map((x) => x.broj)) + 1;
    const uid = (mesto.sistem === 'emost' ? mesto.jid : undefined) ?? mesto.id;
    const requestId = requestIdZaPokusaj(this.org, uid, z.kljuc, z.id, broj);
    const pokusaj = {
      broj,
      requestId,
      pocetak,
      rokMs: this.o.rokSlanjaMs ?? PODRAZUMEVANI_ROK_SLANJA_MS,
      ...(identitet ? { identitet } : {}),
      ...(this.o.esirBroj !== undefined ? { esirBroj: this.o.esirBroj } : {}),
    };
    z = await this.upisi(
      prelaz(z, 'SUBMITTING', pocetak, 'slanje', {
        pokusaji: z.pokusaji + 1,
        requestId,
        esirBroj: this.o.esirBroj,
        pokusajiSlanja: [...raniji, pokusaj],
        nePostojiOd: undefined,
        sledeciPokusaj: undefined,
      }),
    );

    let ishod: IshodPoziva;
    try {
      ishod = await prov.izdaj(mesto, pripremljen, requestId, z.zahtev as ZahtevZaRacun);
    } catch (e) {
      // Konektor ne bi trebalo da baca; ako baci, ne znamo da li je stiglo → najbezbednije.
      ishod = jeFiskalnaGreska(e) && ODBIJEN_PRE_SLANJA.includes(e.kod)
        ? { klasa: 'ODBIJEN', poruka: e.message }
        : { klasa: 'ISHOD_NEPOZNAT', poruka: e instanceof Error ? e.message : 'nepoznata greška' };
    }
    // Ishod se ne sme izgubiti zato što je drugi proces u međuvremenu upisao zapis.
    for (let i = 1; ; i++) {
      try {
        return await this.primeniIshod(z, requestId, ishod);
      } catch (e) {
        if (i >= 5 || !jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')) throw e;
      }
    }
  }

  /**
   * „Izdat“ važi za koji god pokušaj da je (račun postoji). Ostali ishodi menjaju stanje samo ako zapis
   * čeka baš taj pokušaj; inače se upisuje samo njegov kraj.
   */
  private async primeniIshod(poslat: ZapisRacuna, requestId: string, ishod: IshodPoziva): Promise<ZapisRacuna> {
    const sad = this.o.sat.sad();
    // Dok je poziv trajao, oporavak je mogao da pomeri zapis: ishod se primenjuje na tekuće stanje.
    const z = (await this.procitaj(poslat.id)) ?? poslat;
    const proveriPreNovog = ishod.klasa === 'SERTIFIKAT' && ishod.httpStatus !== undefined;
    const klasa = ishod.klasa;
    const pokusajiSlanja = (z.pokusajiSlanja ?? []).map((x) =>
      x.requestId === requestId ? { ...x, kraj: sad, klasa, ...(proveriPreNovog ? { proveriPreNovog } : {}) } : x,
    );
    if (ishod.klasa === 'IZDAT') {
      const rez = uzEsirBroj(ishod.rezultat, z.pokusajiSlanja?.find((x) => x.requestId === requestId)?.esirBroj);
      if (z.stanje === 'SUBMITTING') return this.izdato(z, rez, 'izdat', { pokusajiSlanja });
      return this.podBravomProdaje(z.porudzbina, async () => this.kasniRacun((await this.procitaj(z.id)) ?? z, rez, { pokusajiSlanja }));
    }
    if (z.stanje !== 'SUBMITTING' || z.pokusajiSlanja?.at(-1)?.requestId !== requestId) {
      return z.rezultat ? z : this.azuriraj(z, 'kraj_pokusaja', { pokusajiSlanja });
    }

    switch (ishod.klasa) {
      case 'ODBIJEN': {
        const greske = ishod.greske?.map((g) => `${g.polje}: ${g.kod}`).join('; ');
        const detalj = greske ? `${ishod.poruka} (${greske})` : ishod.poruka;
        const r = await this.upisi(prelaz(z, 'REJECTED', sad, 'odbijen', { pokusajiSlanja, razlozi: dodajRazlog(z.razlozi, { kod: 'odbijen', detalj }) }, detalj));
        await this.objaviGresku(r);
        return r;
      }
      case 'SERTIFIKAT': {
        // TODO(e-most): posle zamene sertifikata ponovno izdavanje ide novim ključem.
        const detalj = `PFR nije prihvatio sertifikat ili PAK: ${ishod.poruka}`;
        const r = await this.upisi(prelaz(z, 'REJECTED', sad, 'sertifikat', { pokusajiSlanja, razlozi: dodajRazlog(z.razlozi, { kod: 'sertifikat_odbijen', detalj }) }, detalj));
        await this.objaviGresku(r);
        return r;
      }
      case 'NIJE_POSLATO':
      case 'PRIVREMENO': {
        const cekaj = Math.max(this.odlaganje(z.pokusaji), this.mirovanje, ishod.retryAfterMs ?? 0);
        return this.upisi(prelaz(z, 'NOT_FISCALIZED', sad, 'nije_fiskalizovan', { pokusajiSlanja, sledeciPokusaj: new Date(sad.getTime() + cekaj) }, ishod.poruka));
      }
      case 'ISHOD_NEPOZNAT': {
        // Nikad ponovo naslepo: samo provera kod PU (proveriKodPU) odlučuje.
        const u = await this.upisi(prelaz(z, 'OUTCOME_UNKNOWN', sad, 'ishod_nepoznat', { pokusajiSlanja }, ishod.poruka));
        return this.zaProveru(u);
      }
    }
  }

  private async zaProveru(z: ZapisRacuna): Promise<ZapisRacuna> {
    const r = await this.upisi(
      prelaz(z, 'RECONCILING', this.o.sat.sad(), 'za_proveru', {
        razlozi: dodajRazlog(z.razlozi, { kod: 'ishod_nepoznat', detalj: 'Ne zna se da li je PFR izdao račun; proveriti kod PU.' }),
      }),
    );
    await this.objaviGresku(r);
    return r;
  }

  private alarm(alarm: string, z: Pick<ZapisRacuna, 'id' | 'organizationId'>): void {
    this.o.log.error('fiskal: alarm', { alarm, zapis: z.id, ...(z.organizationId !== undefined ? { organizacija: z.organizationId } : {}) });
  }

  /** Račun kod PU za zapis koji taj pokušaj više ne čeka (kasni odgovor ili kasni nalaz GET-a). */
  private async kasniRacun(z: ZapisRacuna, rez: RezultatPFR, izmene: Partial<ZapisRacuna> = {}): Promise<ZapisRacuna> {
    const potvrdjen = z.odluka?.dokazNePostoji !== undefined;
    switch (z.stanje) {
      case 'RECONCILING':
      case 'SUBMITTING':
        return this.izdato(z, rez, 'izdat', izmene);
      case 'OUTCOME_UNKNOWN':
      case 'NOT_FISCALIZED':
        return this.izdato(await this.upisi(prelaz(z, 'RECONCILING', this.o.sat.sad(), 'za_proveru')), rez, 'izdat', izmene);
      case 'REJECTED':
      case 'OTKAZAN': {
        // Noviji nosilac prodaje koji je kod PU (ili može biti) → ovo je višak. Neposlat se gasi.
        let zauzeto = false;
        for (const y of await this.drugiNosioci(z)) {
          const neposlat = y.stanje === 'NOT_FISCALIZED' || this.cekaRaniji(y) || (y.pokusaji === 0 && (y.stanje === 'RECEIVED' || y.stanje === 'ZA_PREGLED'));
          if (!neposlat) {
            zauzeto = true;
            continue;
          }
          try {
            await this.upisi(prelaz(y, 'OTKAZAN', this.o.sat.sad(), 'zamenjen', { sledeciPokusaj: undefined }, `raniji račun ${rez.pfrBroj}`));
          } catch (e) {
            if (!jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')) throw e;
            zauzeto = true;
          }
        }
        if (!zauzeto) {
          const cekao = (await this.o.skladiste.tok(z.id)).find((t) => t.dogadjaj === 'kasni_racun_ceka' && t.detalj === rez.pfrBroj);
          const predugo = cekao !== undefined && this.o.sat.sad().getTime() - cekao.vreme.getTime() >= NAJDUZE_CEKANJE_MESTA_MS;
          if (!predugo && (await this.mestoUToku(z))) zauzeto = true;
        }
        if (zauzeto) {
          // Dok noviji nije razrešen, ne zna se koji račun je prodaja: ako on nema svoj, ovaj je jedini.
          if ((await this.drugiNosioci(z)).some((y) => y.stanje === 'FISCALIZED')) break;
          const tok = await this.o.skladiste.tok(z.id);
          if (!tok.some((t) => t.dogadjaj === 'kasni_racun_ceka' && t.detalj === rez.pfrBroj)) {
            await this.o.skladiste.dodajTok({ zapisId: z.id, vreme: this.o.sat.sad(), dogadjaj: 'kasni_racun_ceka', detalj: rez.pfrBroj });
            this.alarm('duplikat_kod_pu', z);
            if (potvrdjen) this.alarm('potreban_storno', z);
            await this.objaviGresku(z);
          }
          return z;
        }
        const sta = z.stanje === 'OTKAZAN' ? 'Otkazan' : 'Odbijen';
        let razlozi = dodajRazlog(
          z.razlozi.filter((r) => r.kod !== 'odbijen' && r.kod !== 'sertifikat_odbijen'),
          { kod: 'duplikat_kod_pu', detalj: `${sta} dokument je ipak izdat (${rez.pfrBroj}); proveriti storno.` },
        );
        if (potvrdjen) razlozi = dodajRazlog(razlozi, razlogStornaPosleOdluke(rez.pfrBroj));
        const u = z.stanje === 'REJECTED' ? await this.upisi(prelaz(z, 'RECONCILING', this.o.sat.sad(), 'za_proveru')) : z;
        const r = await this.izdato({ ...u, razlozi }, rez, 'izdat_posle_razresenja', izmene);
        this.alarm('duplikat_kod_pu', r);
        if (potvrdjen) this.alarm('potreban_storno', r);
        await this.objaviGresku(r);
        return r;
      }
      default:
        break;
    }
    if (z.rezultat?.pfrBroj !== rez.pfrBroj) await this.zabeleziDuplikat(z, rez);
    return z;
  }

  /**
   * Sledeće mesto iste prodaje je rezervisano, a zapis još nije upisan (drugi proces ga upravo pravi): kao da ga
   * drži. Prvo slobodno mesto zauzima `z`, da ga noviji zahtev zatekne.
   */
  private async mestoUToku(z: ZapisRacuna): Promise<boolean> {
    if (!z.zahtev || z.ulogaULancu || z.originalId !== undefined || z.transakcija !== 'Sale') return false;
    if (z.vrsta !== 'Normal' && z.vrsta !== 'Training') return false;
    const osnova = kljucProdaje(this.org, z.zahtev, { vrsta: z.vrsta, transakcija: z.transakcija });
    if (!osnova) return false;
    for (let generacija = 0; ; generacija++) {
      const r = await this.o.skladiste.rezervisiKljuc(`${osnova}#0.${generacija}`, osnova, z.id);
      if (r.nov) return false;
      if (r.zapisId !== z.id && !(await this.procitaj(r.zapisId))) return true;
    }
  }

  /**
   * Drugi račun kod PU za isti dokument: dobija svoj zapis (da se vidi u žurnalu i može stornirati)
   * i upozorenje. Ne razdužuje zalihe, ne objavljuje `racun.fiskalizovan` i ne ulazi u avansni lanac.
   */
  private async zabeleziDuplikat(z: ZapisRacuna, rez: RezultatPFR): Promise<void> {
    if (await this.o.skladiste.poPfrBroju(rez.pfrBroj)) return;
    const sad = this.o.sat.sad();
    const kljuc = `${z.kljuc}:duplikat:${rez.pfrBroj}`;
    const noviId = noviIdZapisa();
    const rezervacija = await this.o.skladiste.rezervisiKljuc(kljuc, z.hesTela, noviId);
    const id = rezervacija.nov ? noviId : rezervacija.zapisId;
    const { lanacId: _l, ulogaULancu: _u, pokusajiSlanja: _p, sledeciPokusaj: _s, nePostojiOd: _n, odluka: _o, zaustavi: _z, ...osnova } = z;
    const { esirBroj, ...cist } = rez as RezultatSaEsir;
    const d: ZapisRacuna = {
      ...osnova,
      ...(esirBroj !== undefined ? { esirBroj } : {}),
      id,
      kljuc,
      duplikatOd: z.duplikatOd ?? z.id,
      stanje: 'FISCALIZED',
      rezultat: this.saNasomOsnovicom(z, cist),
      razlozi: [
        { kod: 'duplikat_kod_pu', detalj: `Drugi račun za isti dokument (zapis ${z.id}); potreban storno.` },
        ...(z.odluka?.dokazNePostoji !== undefined ? [razlogStornaPosleOdluke(rez.pfrBroj)] : []),
      ],
      kreiran: sad,
      azuriran: sad,
      verzija: 1,
    };
    try {
      // `dovrsen` u istom upisu: duplikat nema šta da se dopunjava, ni posle pada.
      await this.o.skladiste.sacuvaj(d, [
        { zapisId: id, vreme: sad, dogadjaj: 'duplikat', uStanje: 'FISCALIZED', detalj: rez.pfrBroj },
        { zapisId: id, vreme: sad, dogadjaj: 'dovrsen' },
      ]);
    } catch (e) {
      // Drugi proces je upravo upisao isti duplikat.
      if (jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')) return;
      throw e;
    }
    this.o.log.error('fiskal: DUPLIKAT kod PU', { zapis: z.id, duplikat: id });
    this.alarm('duplikat_kod_pu', d);
    if (z.odluka?.dokazNePostoji !== undefined) this.alarm('potreban_storno', d);
    await this.objaviGresku(d);
  }

  private saNasomOsnovicom(z: ZapisRacuna, rez: RezultatPFR): RezultatPFR {
    const nasi = new Map((z.pripremljen?.porezi ?? []).map((p) => [p.oznaka, p.osnovica]));
    return { ...rez, porezi: rez.porezi.map((p) => ({ ...p, osnovica: nasi.get(p.oznaka) ?? p.osnovica })) };
  }

  /** Posle PFR broja: provera do pare, osnovica iz našeg računa, događaj i lanac. */
  private async izdato(z: ZapisRacuna, rez: RezultatPFR, dogadjaj: string, izmene: Partial<ZapisRacuna> = {}, tok: ZapisToka[] = []): Promise<ZapisRacuna> {
    const { brojUMinimaxu, esirBroj, ...cist } = rez as RezultatSaEsir & { brojUMinimaxu?: string };
    const rezultat = this.saNasomOsnovicom(z, cist);
    const resava = [
      'ishod_nepoznat', 'tudji_racun', 'ogranicenje_ponavljanja', 'identitet_pfr_promenjen', 'raniji_neproveren', 'provera_bez_odgovora', 'brava_izgubljena',
    ];
    let razlozi = z.razlozi.filter((r) => !resava.includes(r.kod));
    if (z.ukupno !== undefined) {
      const raz = proveriDoPare(rezultat.ukupno, z.ukupno, 'Iznos iz PFR-a');
      if (raz) razlozi = dodajRazlog(razlozi, raz);
    }
    const r = await this.upisi(
      prelaz(z, 'FISCALIZED', this.o.sat.sad(), dogadjaj, { ...izmene, rezultat, razlozi, ...(brojUMinimaxu ? { brojUMinimaxu } : {}), ...(esirBroj !== undefined ? { esirBroj } : {}) }, rezultat.pfrBroj),
      tok,
    );
    await this.dovrsi(r);
    return r;
  }

  /**
   * Lanac i događaj posle FISCALIZED. Ne baca: račun postoji i pozivalac to mora da sazna.
   * Bez stavke `dovrsen` u dnevniku posao ponavlja oporavak (oba upisa su idempotentna).
   */
  private async dovrsi(z: ZapisRacuna): Promise<boolean> {
    let uspeh = true;
    const korak = async (posao: () => Promise<unknown>) => {
      try {
        await posao();
      } catch (e) {
        uspeh = false;
        this.o.log.error('fiskal: dopuna posle izdavanja nije uspela', { zapis: z.id, greska: e instanceof Error ? e.message : 'nepoznata' });
      }
    };
    if (z.ulogaULancu) await korak(() => this.upisiULanac(z));
    await korak(() => this.objaviIzdat(z));
    if (uspeh) await korak(() => this.o.skladiste.dodajTok({ zapisId: z.id, vreme: this.o.sat.sad(), dogadjaj: 'dovrsen' }));
    return uspeh;
  }

  private odlaganje(pokusaji: number): number {
    const { pocetnoMs, najviseMs } = this.o.ponavljanje ?? PODRAZUMEVANO_PONAVLJANJE;
    return Math.min(najviseMs, pocetnoMs * 2 ** Math.max(0, pokusaji - 1));
  }

  protected async zaPregled(z: ZapisRacuna, razlozi: RazlogZaPregled[], izmene: Partial<ZapisRacuna> = {}): Promise<ZapisRacuna> {
    let svi = z.razlozi;
    for (const r of razlozi) svi = dodajRazlog(svi, r);
    const r = await this.upisi(prelaz(z, 'ZA_PREGLED', this.o.sat.sad(), 'za_pregled', { ...izmene, razlozi: svi }, razlozi.map((x) => x.kod).join(', ')));
    await this.objaviGresku(r);
    return r;
  }

  /** Stanje i stavke dnevnika (uključujući odluku operatera) idu u jednom upisu. */
  protected async upisi(p: Prelaz, uz: ZapisToka[] = []): Promise<ZapisRacuna> {
    await this.o.skladiste.sacuvaj(p.zapis, [...uz, p.tok]);
    this.o.log.info('fiskal: prelaz', { zapis: p.zapis.id, iz: p.tok.izStanja ?? '', u: p.zapis.stanje, dogadjaj: p.tok.dogadjaj });
    return p.zapis;
  }

  /** Izmena bez promene stanja (npr. pripremljen račun); i ona ide u dnevnik. */
  protected async azuriraj(z: ZapisRacuna, dogadjaj: string, izmene: Partial<ZapisRacuna>, uz: ZapisToka[] = [], detalj?: string): Promise<ZapisRacuna> {
    const sad = this.o.sat.sad();
    const novi: ZapisRacuna = { ...z, ...izmene, id: z.id, kljuc: z.kljuc, stanje: z.stanje, azuriran: sad, verzija: z.verzija + 1 };
    await this.o.skladiste.sacuvaj(novi, [...uz, { zapisId: z.id, vreme: sad, dogadjaj, ...(detalj !== undefined ? { detalj } : {}) }]);
    return novi;
  }

  private vrstaDogadjaja(z: ZapisRacuna): VrstaDogadjaja {
    // Prodaja koja ispravlja dupliranu refundaciju nije nova prodaja.
    if (z.transakcija === 'Sale') return z.ispravljaDuplikat !== undefined ? 'storno.izvrsen' : 'racun.fiskalizovan';
    return z.razlogStorna !== undefined ? 'storno.izvrsen' : 'refundacija.izvrsena';
  }

  // TODO(e-most): `sacuvaj` i `objavi` u istoj transakciji baze (pravi outbox); do tada ih spaja oporavak.
  private async objaviIzdat(z: ZapisRacuna): Promise<void> {
    // Kopija nije nov promet, refundacija avansa pri zatvaranju nije povraćaj novca, a duplikat nije
    // druga prodaja: nijedan ne sme da pokrene ni zalihe ni isplatu.
    if (z.vrsta === 'Copy' || z.ulogaULancu === 'zatvaranje' || z.duplikatOd !== undefined) return;
    const vrsta = this.vrstaDogadjaja(z);
    const pfrBroj = z.rezultat?.pfrBroj ?? z.id;
    const d: Dogadjaj = {
      kljuc: `${pfrBroj}:${vrsta}`,
      vrsta,
      zapisId: z.id,
      porudzbina: z.porudzbina,
      pfrBroj,
      stavke: (z.pripremljen?.stavke ?? []).map((s) => ({ naziv: s.naziv, ...(s.sifra !== undefined ? { sifra: s.sifra } : {}), kolicina: s.kolicina, ukupno: s.ukupno })),
      razduziZalihe: !z.bezZaliha && razduziZalihe({
        provajder: z.provajder,
        vrsta: z.vrsta,
        transakcija: z.transakcija,
        kanal: z.kanal,
        magacin: this.o.magacin({ prodavnica: z.prodavnica, kanal: z.kanal, ...(z.lokacija !== undefined ? { lokacija: z.lokacija } : {}) }),
      }),
    };
    if (z.organizationId !== undefined) d.organizationId = z.organizationId;
    if (z.lokacija !== undefined) d.lokacija = z.lokacija;
    if (z.ispravljaDuplikat !== undefined) d.duplikatOd = z.ispravljaDuplikat;
    await this.o.outbox.objavi(d);
  }

  private async objaviGresku(z: ZapisRacuna): Promise<void> {
    const d: Dogadjaj = {
      kljuc: `${z.id}:racun.greska:${z.verzija}`,
      vrsta: 'racun.greska',
      zapisId: z.id,
      porudzbina: z.porudzbina,
      stavke: [],
      razduziZalihe: false,
    };
    if (z.organizationId !== undefined) d.organizationId = z.organizationId;
    if (z.lokacija !== undefined) d.lokacija = z.lokacija;
    await this.o.outbox.objavi(d);
  }

  /**
   * GET po svim RequestId-evima zapisa, pod identitetom kojim je poslat (posle zamene sertifikata starim).
   * „Ne postoji“ samo ako tako kaže svaki, i to pod poznatim identitetom.
   */
  private async proveriSve(z: ZapisRacuna, mesto: FiskalnoMesto, prov: FiscalProvider, rok?: number): Promise<ProveraSvih> {
    const nadjeni: RezultatPFR[] = [];
    const neodgovarajuci: RezultatPFR[] = [];
    let nejasno: string | undefined;
    let tudji: string | undefined;
    let identitet = false;
    let odbijen = false;
    let istekao = false;
    const sada = await this.identitet(prov, mesto);
    const dodaj = (lista: RezultatPFR[], r: RezultatPFR) => {
      if (!lista.some((x) => x.pfrBroj === r.pfrBroj)) lista.push(r);
    };
    for (const pokusaj of pokusajiZaProveru(z)) {
      let m = mesto;
      if (!istiIdentitet(pokusaj.identitet, sada)) {
        if (sigurnoNijeStiglo(pokusaj)) continue;
        const staro = pokusaj.identitet ? await this.staroMesto(prov, mesto, pokusaj.identitet) : undefined;
        if (!staro) {
          identitet = true;
          continue;
        }
        m = staro;
      }
      let i: IshodProvere;
      try {
        i = await this.proveriDoRoka(prov, m, pokusaj.requestId, rok);
      } catch (e) {
        i = { klasa: 'NEJASNO', poruka: e instanceof Error ? e.message : 'greška provere' };
      }
      if (i === ROK_ISTEKAO) istekao = true;
      if (i.klasa === 'NEJASNO') {
        if (i.odbijen) odbijen = true;
        else nejasno = i.poruka;
      }
      // Stariji zapis bez podataka o identitetu: „ne postoji“ pod današnjim sertifikatom ne dokazuje ništa.
      if (i.klasa === 'NE_POSTOJI' && !pokusaj.identitet && prov.identitet && !sigurnoNijeStiglo(pokusaj)) identitet = true;
      if (i.klasa !== 'NADJEN') continue;
      const rez = uzEsirBroj(i.rezultat, pokusaj.esirBroj);
      const drugi = await this.o.skladiste.poPfrBroju(rez.pfrBroj);
      const zasto = zastoNijeNas(z, m, rez);
      if (drugi?.id === z.id) dodaj(nadjeni, rez);
      else if (drugi?.duplikatOd === z.id) {
        // Kod razrešenog zapisa je već obračunat; nerazrešen se ne sme slati dok račun postoji.
        if (z.stanje !== 'FISCALIZED' && !oslobodjen(z)) nejasno ??= `${rez.pfrBroj} je već upisan kao duplikat`;
      } else if (drugi) tudji = `${rez.pfrBroj}: već pripada drugom zapisu`;
      else if (zasto) {
        tudji = `${rez.pfrBroj}: ${zasto}`;
        dodaj(neodgovarajuci, rez);
      } else dodaj(nadjeni, rez);
    }
    nadjeni.sort((a, b) => Number(a.ukupno !== z.ukupno) - Number(b.ukupno !== z.ukupno));
    const klasa = nadjeni.length ? 'NADJEN' : tudji !== undefined ? 'TUDJI' : identitet || odbijen || nejasno !== undefined ? 'NEJASNO' : 'NE_POSTOJI';
    const poruka =
      tudji ??
      (identitet
        ? 'UID, URL ili sertifikat su promenjeni posle slanja, a stari nisu dostupni'
        : odbijen
          ? 'PFR ne prihvata sertifikat ili PAK pri proveri'
          : (nejasno ?? ''));
    return { klasa, nadjeni, neodgovarajuci, poruka, identitet, odbijen, istekao, ...(nejasno !== undefined ? { nejasno } : {}) };
  }

  /** Krajnji trenutak (stvarni sat, ne `Clock`) za GET-ove dok se drži brava. */
  private rokPodBravom(): number {
    return Date.now() + (this.o.rokProvereMs ?? PODRAZUMEVANI_ROK_PROVERE_MS);
  }

  /** GET sa rokom: napušten poziv samo čita, pa se njegov kasniji ishod odbacuje. */
  private async proveriDoRoka(prov: FiscalProvider, mesto: FiskalnoMesto, requestId: string, rok: number | undefined): Promise<IshodProvere> {
    if (rok === undefined) return prov.proveri(mesto, requestId);
    const ostalo = rok - Date.now();
    if (ostalo <= 0) return ROK_ISTEKAO;
    const poziv = prov.proveri(mesto, requestId);
    let tajmer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([poziv, new Promise<IshodProvere>((r) => (tajmer = setTimeout(() => r(ROK_ISTEKAO), ostalo)))]);
    } finally {
      clearTimeout(tajmer);
      poziv.catch(() => undefined);
    }
  }

  private starijeOdPraga(z: ZapisRacuna, sad: Date): boolean {
    const od = (z.pokusajiSlanja?.length ? krajSlanja(z) : undefined) ?? z.kreiran.getTime();
    return sad.getTime() - od >= PRAG_ODLUKE_MS;
  }

  /** Nalaz koji se sam neće razrešiti (presuđuje operater), ili `undefined` (prolazno, ponoviti). */
  private trajnaPrepreka(z: ZapisRacuna, p: ProveraSvih, naknadnaPala: boolean): RazlogZaPregled | undefined {
    if (p.klasa === 'TUDJI') return { kod: 'tudji_racun', detalj: `Račun nađen kod PU nije prihvaćen (${p.poruka}).` };
    if (p.identitet) return { kod: 'identitet_pfr_promenjen', detalj: `${p.poruka}; provera nije moguća dok se ne vrate ili operater ne presudi.` };
    if (p.odbijen) return { kod: 'sertifikat_odbijen', detalj: `${p.poruka}; ispravite sertifikat ili PAK, ili operater presudi.` };
    // Jedan neuspeo GET (ili istekao rok) nije dovoljan: ni naknadna provera u pozadini nije dobila odgovor.
    if (p.nejasno !== undefined && !p.istekao && naknadnaPala && this.starijeOdPraga(z, this.o.sat.sad())) {
      return { kod: 'provera_bez_odgovora', detalj: `Kod PU se ni posle 24 h ne može proveriti (${p.nejasno}); operater presuđuje.` };
    }
    return undefined;
  }

  /** Ishod poslednje naknadne provere zapisa; `zavrsena` = faza od 24 h prošla je sa jasnim odgovorom i bez tuđeg nalaza. */
  private async stanjeNaknadne(z: ZapisRacuna): Promise<'zavrsena' | 'pala' | 'nema'> {
    const tok = await this.o.skladiste.tok(z.id);
    const p = tok.filter((t) => t.dogadjaj === 'naknadna_15m' || t.dogadjaj === 'naknadna_24h' || t.dogadjaj === 'naknadna_nejasna').at(-1);
    if (p && (p.dogadjaj === 'naknadna_nejasna' || p.detalj === BEZ_ODGOVORA)) return 'pala';
    return p?.dogadjaj === 'naknadna_24h' && !tok.some((t) => t.dogadjaj === 'naknadna_tudji') ? 'zavrsena' : 'nema';
  }

  /** Zapis koji blokira prodaju: razlog, alarm i `racun.greska`, jednom po kodu razloga. */
  private async upozoriOperatera(z: ZapisRacuna, razlog: RazlogZaPregled): Promise<ZapisRacuna> {
    if ((await this.o.skladiste.tok(z.id)).some((t) => t.dogadjaj === 'prodaja_blokirana' && t.detalj === razlog.kod)) return z;
    const r = await this.azuriraj(z, 'prodaja_blokirana', { razlozi: dodajRazlog(z.razlozi, razlog) }, [], razlog.kod);
    this.alarm('prodaja_blokirana', r);
    await this.objaviGresku(r);
    return r;
  }

  private async staroMesto(prov: FiscalProvider, mesto: FiskalnoMesto, identitet: IdentitetPfr): Promise<FiskalnoMesto | undefined> {
    try {
      return await prov.zaIdentitet?.(mesto, identitet);
    } catch {
      return undefined;
    }
  }

  /**
   * Niz `totalCounter` istog `requestedBy` među izdatim računima poslednjih dana: rupa starija od 24 h znači da PU
   * ima račun koji mi nemamo, ili je isti sertifikat korišćen van ovog servisa. Zato svaki ESIR mora imati
   * zaseban sertifikat (bezbednosni element): sa deljenim su rupe očekivane i alarm ne govori ništa.
   * Svaka rupa (potpisnik i opseg) prijavljuje se jednom.
   */
  async proveriBrojac(): Promise<number> {
    const sad = this.o.sat.sad().getTime();
    const od = new Date(sad - NAJDUZE_NAKNADNE_MS - NAKNADNE_PROVERE[1].posleMs);
    const racuni = this.o.skladiste.brojaciOd ? await this.o.skladiste.brojaciOd(od) : await this.brojaciIzZapisa(od);
    const poPotpisniku = new Map<string, BrojacRacuna[]>();
    for (const r of racuni) {
      const lista = poPotpisniku.get(r.potpisnik) ?? [];
      lista.push(r);
      poPotpisniku.set(r.potpisnik, lista);
    }
    let rupe = 0;
    for (const [potpisnik, lista] of poPotpisniku) {
      lista.sort((a, b) => a.totalCounter - b.totalCounter);
      for (let i = 1; i < lista.length; i++) {
        const prethodni = lista[i - 1]!.totalCounter;
        const r = lista[i]!;
        if (r.totalCounter - prethodni <= 1 || sad - r.vreme.getTime() < NAKNADNE_PROVERE[1].posleMs) continue;
        const opseg = `${prethodni + 1}–${r.totalCounter - 1}`;
        const nova = await this.zabeleziJednom({ zapisId: r.zapisId, vreme: new Date(sad), dogadjaj: 'rupa_u_brojacu', detalj: `${potpisnik}:${opseg}` });
        if (!nova) continue;
        this.o.log.error(
          'fiskal: alarm: rupa u totalCounter; PU ima račun koji servis nema ILI je isti sertifikat korišćen van ovog servisa',
          { alarm: 'rupa_u_brojacu', zapis: r.zapisId, potpisnik, opseg, ...(this.o.organizationId !== undefined ? { organizacija: this.o.organizationId } : {}) },
        );
        rupe++;
      }
    }
    return rupe;
  }

  private async brojaciIzZapisa(od: Date): Promise<BrojacRacuna[]> {
    const racuni: BrojacRacuna[] = [];
    for (const z of await this.o.skladiste.uStanju(['FISCALIZED'])) {
      const r = z.rezultat;
      // Brojač vodi bezbednosni element koji traži potpis (`requestedBy`); `signedBy` je kod V-PFR-a isti za sve.
      const potpisnik = r?.requestedBy ?? r?.signedBy;
      if (!this.nas(z) || z.provajder !== 'emost' || !potpisnik || r?.totalCounter === undefined || r.sdcDateTime < od) continue;
      racuni.push({ zapisId: z.id, potpisnik, totalCounter: r.totalCounter, vreme: r.sdcDateTime });
    }
    return racuni;
  }

  private async zabeleziJednom(t: ZapisToka): Promise<boolean> {
    if (this.o.skladiste.dodajTokJednom) return this.o.skladiste.dodajTokJednom(t);
    if ((await this.o.skladiste.tok(t.zapisId)).some((x) => x.dogadjaj === t.dogadjaj && x.detalj === t.detalj)) return false;
    await this.o.skladiste.dodajTok(t);
    return true;
  }

  /** Primena nalaza sa PU na zapis u RECONCILING (osim „ne postoji“). */
  private async primeniNalaz(z: ZapisRacuna, p: ProveraSvih): Promise<ZapisRacuna> {
    const upozori = async (dogadjaj: string, razlog: RazlogZaPregled): Promise<ZapisRacuna> => {
      if (z.razlozi.some((r) => r.kod === razlog.kod && r.detalj === razlog.detalj)) return z;
      const r = await this.azuriraj(z, dogadjaj, { razlozi: dodajRazlog(z.razlozi, razlog) });
      this.alarm(razlog.kod, r);
      await this.objaviGresku(r);
      return r;
    };
    const [prvi, ...visak] = p.nadjeni;
    if (prvi) {
      for (const v of visak) await this.zabeleziDuplikat(z, v);
      const razlozi = visak.length
        ? dodajRazlog(z.razlozi, { kod: 'duplikat_kod_pu', detalj: `Kod PU postoji još računa za ovaj dokument: ${visak.map((v) => v.pfrBroj).join(', ')}.` })
        : z.razlozi;
      return this.izdato({ ...z, razlozi }, prvi, 'nadjen_kod_pu');
    }
    if (p.klasa === 'TUDJI') {
      return upozori('tudji_racun', { kod: 'tudji_racun', detalj: `Račun nađen kod PU nije prihvaćen (${p.poruka}).` });
    }
    if (p.identitet || p.odbijen) {
      const r = await upozori(
        'identitet_pfr',
        p.identitet
          ? { kod: 'identitet_pfr_promenjen', detalj: `${p.poruka}; provera nije moguća dok se ne vrate ili operater ne presudi.` }
          : { kod: 'sertifikat_odbijen', detalj: `${p.poruka}; ispravite sertifikat ili PAK, ili operater presudi.` },
      );
      if (r !== z) await this.proveriBrojac();
      return r;
    }
    await this.o.skladiste.dodajTok({ zapisId: z.id, vreme: this.o.sat.sad(), dogadjaj: 'provera_nejasna', detalj: p.poruka });
    return z;
  }

  /**
   * Za zapis sa nepoznatim ishodom pita PFR po svim RequestId-evima, tek posle perioda mirovanja.
   * Nađen → izdat; dva odgovora „ne postoji“ razmaknuta za mirovanje → NOT_FISCALIZED; inače ostaje.
   */
  async proveriKodPU(kljuc: string): Promise<ZapisRacuna> {
    const z0 = await this.poKljucu(kljuc);
    if (!z0) throw new FiskalnaGreska('NEPOZNAT_RACUN', 'Nema zapisa za ovaj ključ.', { kljuc });
    return this.poslovi.pokreni(this.uMapi(kljuc), z0.hesTela, async () => {
      let z = (await this.procitaj(z0.id)) ?? z0;
      const sad = this.o.sat.sad();
      if (this.cekaRaniji(z)) return (await this.proveriRanije(z.id)) ?? z;
      if (z.stanje === 'OUTCOME_UNKNOWN') z = await this.upisi(prelaz(z, 'RECONCILING', sad, 'za_proveru'));
      if (z.stanje !== 'RECONCILING' || !this.jeMirovanjeProslo(z, sad)) return z;
      const { mesto, prov } = await this.mestoZapisa(z);
      const p = await this.proveriSve(z, mesto, prov);
      if (p.klasa !== 'NE_POSTOJI') return this.primeniNalaz(z, p);
      if (!z.nePostojiOd) return this.azuriraj(z, 'ne_postoji_prva_provera', { nePostojiOd: sad });
      if (sad.getTime() - z.nePostojiOd.getTime() < this.mirovanje) return z;
      // Posle ograničenja ponavljanja ostaje za operatera (otkazi).
      if (this.prekoracenoPonavljanje(z, sad)) {
        if (z.razlozi.some((r) => r.kod === 'ogranicenje_ponavljanja')) return z;
        const r = await this.azuriraj(z, 'ogranicenje_ponavljanja', { razlozi: dodajRazlog(z.razlozi, RAZLOG_OGRANICENJA) });
        this.alarm('ogranicenje_ponavljanja', r);
        await this.objaviGresku(r);
        return r;
      }
      return this.upisi(
        prelaz(z, 'NOT_FISCALIZED', sad, 'ne_postoji_kod_pu', {
          razlozi: z.razlozi.filter((r) => r.kod !== 'ishod_nepoznat' && r.kod !== 'identitet_pfr_promenjen' && r.kod !== 'sertifikat_odbijen'),
          sledeciPokusaj: sad,
        }),
      );
    });
  }

  private async mestoZapisa(z: ZapisRacuna): Promise<{ mesto: FiskalnoMesto; prov: FiscalProvider }> {
    const p = await this.podesavanje();
    const mesto = p.mesta.find((m) => m.id === z.fiskalnoMestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${z.fiskalnoMestoId ?? '?'} ne postoji.`);
    const prov = this.provajder(mesto);
    if (!prov) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Za mesto ${mesto.id} nema provajdera.`);
    return { mesto, prov };
  }

  /**
   * Ponavlja NOT_FISCALIZED kojima je došlo vreme: uvek prvo GET po ranijim RequestId-evima,
   * a slanje samo na „ne postoji“. Na početku oporavlja zaglavljene zapise.
   */
  async obradiNaCekanju(): Promise<IshodObrade> {
    await this.oporaviZaglavljene();
    if (this.o.skladiste.nedovrseni) await this.dopuniNedovrsene(await this.o.skladiste.nedovrseni());
    const sad = this.o.sat.sad();
    const cekaju = (await this.o.skladiste.uStanju(['NOT_FISCALIZED'])).filter(
      (z) => this.nas(z) && (!z.sledeciPokusaj || z.sledeciPokusaj.getTime() <= sad.getTime()) && this.jeMirovanjeProslo(z, sad),
    );
    let izdato = 0;
    for (const z0 of (await this.o.skladiste.uStanju(['RECONCILING'])).filter((z) => this.nas(z) && this.cekaRaniji(z))) {
      await this.bezPrekida(z0, () => this.proveriRanije(z0.id));
    }
    for (const z0 of cekaju) {
      const r = await this.bezPrekida(z0, async () => {
        const z = await this.procitaj(z0.id);
        if (!z || z.stanje !== 'NOT_FISCALIZED') return z;
        const raniji = await this.podBravomProdaje(z.porudzbina, () => this.ranijiSprecavaSlanje(z));
        if (raniji !== 'ne') {
          const u = await this.procitaj(z.id);
          return raniji === 'neproveren' && u?.stanje === 'NOT_FISCALIZED' ? this.zadrziZamenu(u) : u;
        }
        const { mesto, prov } = await this.mestoZapisa(z);
        if (z.pokusaji > 0) {
          const p = await this.proveriSve(z, mesto, prov);
          if (p.klasa === 'NADJEN' || p.klasa === 'TUDJI' || p.identitet || p.odbijen) {
            return this.primeniNalaz(await this.upisi(prelaz(z, 'RECONCILING', this.o.sat.sad(), 'za_proveru')), p);
          }
          if (p.klasa === 'NEJASNO') {
            const cekaj = Math.max(this.odlaganje(z.pokusaji), this.mirovanje);
            const u = await this.azuriraj(z, 'provera_nejasna', { sledeciPokusaj: new Date(sad.getTime() + cekaj) });
            return this.prekoracenoPonavljanje(u, sad) ? this.obustaviPonavljanje(u) : u;
          }
          if (this.prekoracenoPonavljanje(z, sad)) return this.obustaviPonavljanje(z);
        }
        return this.posalji(z, mesto, prov);
      });
      if (r?.stanje === 'FISCALIZED') izdato++;
    }
    const jos = (await this.o.skladiste.uStanju(['NOT_FISCALIZED'])).length;
    return { pokusano: cekaju.length, izdato, jos };
  }

  private async obustaviPonavljanje(z: ZapisRacuna): Promise<ZapisRacuna> {
    const r = await this.upisi(
      prelaz(z, 'RECONCILING', this.o.sat.sad(), 'ogranicenje_ponavljanja', {
        sledeciPokusaj: undefined,
        razlozi: dodajRazlog(z.razlozi, RAZLOG_OGRANICENJA),
      }),
    );
    this.alarm('ogranicenje_ponavljanja', r);
    await this.objaviGresku(r);
    return r;
  }

  /** Posao nad jednim zapisom u obilasku: greška jednog ne zaustavlja ostale. */
  private async bezPrekida(z: ZapisRacuna, posao: () => Promise<ZapisRacuna | undefined>): Promise<ZapisRacuna | undefined> {
    try {
      return await this.poslovi.pokreni(this.uMapi(z.kljuc), z.hesTela, posao);
    } catch (e) {
      this.o.log.warn('fiskal: obrada zapisa nije uspela', { zapis: z.id, greska: e instanceof Error ? e.message : 'nepoznata' });
      return undefined;
    }
  }

  /** SUBMITTING posle roka ide na proveru (nikad pravo na ponovno slanje); neposlati RECEIVED se nastavljaju. */
  private async oporaviZaglavljene(): Promise<{ naProveru: number; nastavljeno: number }> {
    let naProveru = 0;
    let nastavljeno = 0;
    for (const z0 of await this.o.skladiste.uStanju(['SUBMITTING', 'OUTCOME_UNKNOWN', 'RECEIVED'])) {
      if (!this.nas(z0)) continue;
      const sad = this.o.sat.sad();
      const mirovao = sad.getTime() >= z0.azuriran.getTime() + this.mirovanje;
      if (z0.stanje === 'SUBMITTING' ? !this.jeMirovanjeProslo(z0, sad) : !mirovao) continue;
      await this.bezPrekida(z0, async () => {
        const z = await this.procitaj(z0.id);
        if (!z || z.stanje !== z0.stanje) return z;
        if (z.stanje === 'SUBMITTING') {
          naProveru++;
          return this.zaProveru(await this.upisi(prelaz(z, 'OUTCOME_UNKNOWN', sad, 'oporavak', {}, 'slanje je prekinuto')));
        }
        if (z.stanje === 'OUTCOME_UNKNOWN') {
          naProveru++;
          return this.zaProveru(z);
        }
        if (z.pokusaji > 0 || !z.zahtev) return z;
        const starost = this.o.ogranicenja?.najvecaStarostMs ?? PODRAZUMEVANO_OGRANICENJE.najvecaStarostMs;
        if (sad.getTime() - z.kreiran.getTime() >= starost) {
          this.alarm('ogranicenje_ponavljanja', z);
          return this.zaPregled(z, [{ kod: 'ogranicenje_ponavljanja', detalj: 'Zahtev je prekinut i prestar; proverite pre ponovnog izdavanja.' }]);
        }
        nastavljeno++;
        return this.prvoSlanjePonovo(z, z.zahtev, await this.nacrtIzZapisa(z));
      });
    }
    return { naProveru, nastavljeno };
  }

  private async dopuniNedovrsene(zapisi: ZapisRacuna[]): Promise<number> {
    let n = 0;
    for (const z of [...zapisi].sort((a, b) => a.azuriran.getTime() - b.azuriran.getTime())) {
      if (this.nas(z) && (await this.dovrsi(z))) n++;
    }
    return n;
  }

  /**
   * Oporavak posle pada: poziva se na startu i periodično (`obradiNaCekanju` već radi deo za zaglavljene).
   * Dopunjava i događaje i lanac za sve FISCALIZED bez stavke `dovrsen`.
   */
  async oporavi(): Promise<IshodOporavka> {
    const r = await this.oporaviZaglavljene();
    let zapisi = this.o.skladiste.nedovrseni ? await this.o.skladiste.nedovrseni() : undefined;
    if (!zapisi) {
      zapisi = [];
      for (const z of await this.o.skladiste.uStanju(['FISCALIZED'])) {
        if (!(await this.o.skladiste.tok(z.id)).some((t) => t.dogadjaj === 'dovrsen')) zapisi.push(z);
      }
    }
    return { ...r, dovrseno: await this.dopuniNedovrsene(zapisi) };
  }

  /**
   * Odustajanje od dokumenta, da bi prodaja mogla pod novim ključem (ili drugim uređajem).
   * Dozvoljeno samo ako nikad nije poslat ili GET posle mirovanja kaže da ne postoji;
   * za nepoznat ishod potrebna je i ranija provera (`proveriKodPU`).
   */
  async otkazi(kljuc: string): Promise<ZapisRacuna> {
    const z0 = await this.poKljucu(kljuc);
    if (!z0) throw new FiskalnaGreska('NEPOZNAT_RACUN', 'Nema zapisa za ovaj ključ.', { kljuc });
    const odbij = (poruka: string) => new FiskalnaGreska('NEDOZVOLJENA_RADNJA', poruka, { kljuc });
    return this.poslovi.pokreni(this.uMapi(kljuc), z0.hesTela, async () => {
      const z = (await this.procitaj(z0.id)) ?? z0;
      const sad = this.o.sat.sad();
      if (z.stanje === 'OTKAZAN') return z;
      if (z.stanje === 'FISCALIZED' || z.stanje === 'REJECTED') throw odbij(`Dokument je u stanju ${z.stanje}.`);
      if (z.pokusaji > 0) {
        if (z.stanje !== 'NOT_FISCALIZED' && z.stanje !== 'RECONCILING') throw odbij('Slanje je u toku.');
        const prvaProvera = z.stanje === 'RECONCILING' ? z.nePostojiOd : undefined;
        // Zadržana zamena nije u nepoznatom ishodu: njeni pokušaji se ispod proveravaju jednim GET-om.
        if (z.stanje === 'RECONCILING' && !this.cekaRaniji(z) && (!prvaProvera || sad.getTime() - prvaProvera.getTime() < this.mirovanje)) {
          throw odbij('Prvo proverite kod PU (dve provere razmaknute za period mirovanja).');
        }
        if (!this.jeMirovanjeProslo(z, sad)) throw odbij('Period mirovanja posle slanja još nije istekao.');
        const { mesto, prov } = await this.mestoZapisa(z);
        const p = await this.proveriSve(z, mesto, prov);
        if (p.klasa !== 'NE_POSTOJI') {
          if (p.klasa !== 'NADJEN') throw odbij('Provera kod PU nije dala jasan odgovor.');
          const u = z.stanje === 'RECONCILING' ? z : await this.upisi(prelaz(z, 'RECONCILING', sad, 'za_proveru'));
          return this.primeniNalaz(u, p);
        }
      }
      return this.upisi(prelaz(z, 'OTKAZAN', sad, 'otkazan', { sledeciPokusaj: undefined }));
    });
  }

  /**
   * Posle razrešenja (+15 min i +24 h) ponovo pita PFR po svim RequestId-evima zapisa sa više pokušaja,
   * otkazanih posle slanja i odbijenih sa 401/403. Nađen račun se upisuje (duplikat ili, bez drugog
   * nosioca prodaje, na sam zapis). E-most je pokreće periodično.
   */
  async naknadnaProvera(): Promise<IshodNaknadneProvere> {
    const sad = this.o.sat.sad();
    const zapisi = this.o.skladiste.zaNaknadnuProveru
      ? await this.o.skladiste.zaNaknadnuProveru(sad)
      : await this.o.skladiste.uStanju(['FISCALIZED', 'REJECTED', 'OTKAZAN']);
    const ishod: IshodNaknadneProvere = { provereno: 0, nadjeno: 0, nejasno: 0 };
    let posleDana = false;
    for (const z0 of zapisi) {
      const starost = sad.getTime() - z0.azuriran.getTime();
      if (!this.nas(z0) || !trebaNaknadnuProveru(z0) || starost < NAKNADNE_PROVERE[0].posleMs) continue;
      await this.bezPrekida(z0, async () => {
        const z = await this.procitaj(z0.id);
        if (!z) return z;
        const tok = await this.o.skladiste.tok(z.id);
        // Operater je potvrdio „ne postoji kod PU“ bez dokaza iz PFR-a: takav se proverava bez kraja.
        const potvrdjen = z.odluka?.dokazNePostoji !== undefined;
        const predugo = sad.getTime() - (krajSlanja(z) ?? z.kreiran.getTime()) >= NAJDUZE_NAKNADNE_MS;
        const dospele = NAKNADNE_PROVERE.filter((f) => starost >= f.posleMs && !tok.some((t) => t.dogadjaj === f.dogadjaj));
        const faza = dospele.at(-1) ?? (potvrdjen && starost >= NAKNADNE_PROVERE[1].posleMs ? NAKNADNE_PROVERE[1] : undefined);
        if (!faza) return z;
        const poslednja = tok.filter((t) => t.dogadjaj === 'naknadna_nejasna' || t.dogadjaj === 'naknadna_dnevna').at(-1);
        const sporo = faza === NAKNADNE_PROVERE[1] && (predugo || poslednja?.dogadjaj === 'naknadna_dnevna');
        if (poslednja && sad.getTime() - poslednja.vreme.getTime() < (sporo ? SPORA_NAKNADNA_MS : faza.ponoviMs)) return z;
        const belezi = (dogadjaj: string, detalj?: string) =>
          this.o.skladiste.dodajTok({ zapisId: z.id, vreme: sad, dogadjaj, ...(detalj !== undefined ? { detalj } : {}) });

        let p: ProveraSvih;
        try {
          const { mesto, prov } = await this.mestoZapisa(z);
          p = await this.proveriSve(z, mesto, prov);
        } catch (e) {
          if (!predugo) throw e;
          // Ni posle roka ne može da se proveri (npr. mesto više ne postoji).
          await this.neproverena(z, tok, potvrdjen, dospele, e instanceof Error ? e.message : 'greška provere', belezi);
          return z;
        }
        if (faza === NAKNADNE_PROVERE[1]) posleDana = true;
        let u = z;
        let ceka = false;
        if (p.nadjeni.length) {
          u = await this.podBravomProdaje(z.porudzbina, async () => {
            let tekuci = (await this.procitaj(z.id)) ?? z;
            for (const rez of p.nadjeni) {
              if (await this.o.skladiste.poPfrBroju(rez.pfrBroj)) continue;
              tekuci = await this.kasniRacun(tekuci, rez);
              if (await this.o.skladiste.poPfrBroju(rez.pfrBroj)) ishod.nadjeno++;
              else ceka = true;
            }
            return tekuci;
          });
        }
        const tudji = p.neodgovarajuci.map((r) => r.pfrBroj).join(', ');
        if (tudji && !u.odluka && !tok.some((t) => t.dogadjaj === 'naknadna_tudji' && t.detalj === tudji)) {
          await belezi('naknadna_tudji', tudji);
          this.alarm('tudji_racun', u);
          await this.objaviGresku(u);
        }
        const bezOdgovora = p.nejasno !== undefined || p.identitet || p.odbijen;
        if (bezOdgovora && predugo) {
          await this.neproverena(u, tok, potvrdjen, dospele, p.poruka, belezi);
        } else if (bezOdgovora || ceka) {
          ishod.nejasno++;
          this.o.log.warn('fiskal: naknadna provera nije dala odgovor', { zapis: z.id });
          await belezi('naknadna_nejasna', p.poruka);
        } else {
          // Potvrđen „ne postoji“ ne dobija fazu od 24 h (ona zatvara posao), nego dnevni trag.
          for (const f of dospele) if (!potvrdjen || f !== NAKNADNE_PROVERE[1]) await belezi(f.dogadjaj);
          if (potvrdjen && faza === NAKNADNE_PROVERE[1]) await belezi('naknadna_dnevna');
          ishod.provereno++;
        }
        return u;
      });
    }
    if (posleDana) await this.proveriBrojac();
    return ishod;
  }

  /**
   * Provera u pozadini ni posle roka nema odgovor: alarm jednom. Ako je potpis moguć, ne odustaje se (jednom
   * dnevno); inače se posao zatvara.
   */
  private async neproverena(
    z: ZapisRacuna,
    tok: ZapisToka[],
    potvrdjen: boolean,
    dospele: readonly (typeof NAKNADNE_PROVERE)[number][],
    poruka: string,
    belezi: (dogadjaj: string, detalj?: string) => Promise<void>,
  ): Promise<void> {
    if (!tok.some((t) => t.dogadjaj === 'naknadna_neproverena')) {
      this.alarm('naknadna_neproverena', z);
      await belezi('naknadna_neproverena');
    }
    if (potvrdjen || mozdaPotpisan(z)) await belezi('naknadna_nejasna', poruka);
    else for (const f of dospele) await belezi(f.dogadjaj, BEZ_ODGOVORA);
  }

  /**
   * Operater potvrđuje da je račun kod PU ipak račun ovog zapisa: nalaz sa drugim UID-om, vrstom ili
   * transakcijom (`tudji_racun`), ili, kad je ishod slanja nepoznat, broj sa portala PU. Ako provera taj broj
   * ne vraća, uz `saPortala` se upisuje ono što je operater pročitao (bez žurnala i QR koda). Odluka i promena
   * stanja se upisuju zajedno.
   */
  async prihvati(
    kljuc: string,
    o: { operater: string; razlog: string; pfrBroj: string; nalog?: string; saPortala?: { vreme: Date } },
  ): Promise<ZapisRacuna> {
    return this.presudi(kljuc, 'prihvaceno', o, async (z, odluka, odbij) => {
      const otvoren = z.stanje === 'RECONCILING';
      const tudj = otvoren && z.razlozi.some((r) => r.kod === 'tudji_racun');
      const nepoznatIshod = (otvoren || oslobodjen(z)) && mozdaPotpisan(z);
      if (!tudj && !nepoznatIshod) throw odbij('Prihvata se samo nalaz koji čeka odluku (`tudji_racun`) ili zapis sa nepoznatim ishodom slanja.');
      if (otvoren && !tudj && !this.jeMirovanjeProslo(z, odluka.vreme)) throw odbij('Period mirovanja posle slanja još nije istekao.');
      const { mesto, prov } = await this.mestoZapisa(z);
      const p = await this.proveriSve(z, mesto, prov, this.rokPodBravom());
      let rez = [...p.nadjeni, ...p.neodgovarajuci].find((r) => r.pfrBroj === o.pfrBroj);
      let razlozi = z.razlozi.filter((r) => r.kod !== 'odbijen' && r.kod !== 'sertifikat_odbijen');
      if (!rez) {
        if (!o.saPortala || !nepoznatIshod) {
          throw new FiskalnaGreska('NEPOZNAT_RACUN', `Račun ${o.pfrBroj} nije nađen kod PU za ovaj zapis.`, { kljuc });
        }
        if (p.nadjeni.length) throw odbij(`Kod PU je za ovaj zapis nađen ${p.nadjeni.map((r) => r.pfrBroj).join(', ')}; prihvatite taj broj.`);
        rez = await this.rezultatSaPortala(z, mesto, o.pfrBroj, o.saPortala.vreme, odbij);
        razlozi = dodajRazlog(razlozi, {
          kod: 'rezultat_uneo_operater',
          detalj: 'Broj i vreme računa uneo je operater sa portala PU; žurnal i QR kod nisu dostupni.',
        });
      }
      for (const v of p.nadjeni) if (v.pfrBroj !== rez.pfrBroj) await this.zabeleziDuplikat(z, v);
      const trag = this.tokOdluke(z, 'operater_prihvatio', odluka, o.pfrBroj);
      if (!otvoren && (await this.drugiNosioci(z)).length) {
        // Prodaju već drži noviji zapis: ovaj račun je višak (ili noviji još nije razrešen).
        const u = await this.kasniRacun({ ...z, razlozi }, rez, { odluka });
        if (!(await this.o.skladiste.poPfrBroju(rez.pfrBroj))) throw odbij('Noviji zapis iste prodaje još nije razrešen; prvo njega razrešite.');
        await this.o.skladiste.dodajTok(trag);
        return u;
      }
      const u = z.stanje === 'REJECTED' ? await this.upisi(prelaz(z, 'RECONCILING', odluka.vreme, 'za_proveru')) : z;
      return this.izdato({ ...u, razlozi }, rez, 'prihvacen', { odluka }, [trag]);
    });
  }

  /** Rezultat iz onoga što operater vidi na portalu PU: broj (`requestedBy-signedBy-totalCounter`) i vreme. */
  private async rezultatSaPortala(
    z: ZapisRacuna,
    mesto: FiskalnoMesto,
    pfrBroj: string,
    vreme: Date,
    odbij: (poruka: string) => FiskalnaGreska,
  ): Promise<RezultatPFR> {
    const [, requestedBy, signedBy, brojac] = /^([A-Za-z0-9]{8})-([A-Za-z0-9]{8})-([1-9]\d{0,14})$/.exec(pfrBroj) ?? [];
    if (!requestedBy || !signedBy || !brojac || !z.pripremljen) throw odbij('PFR broj nije u obliku XXXXXXXX-XXXXXXXX-N.');
    if (mesto.sistem === 'emost' && mesto.jid && requestedBy !== mesto.jid && signedBy !== mesto.jid) {
      throw odbij('UID u PFR broju se ne poklapa sa prodajnim mestom.');
    }
    const t = vreme.getTime();
    if (!(t >= z.kreiran.getTime() - SPORA_NAKNADNA_MS && t <= this.o.sat.sad().getTime() + PODRAZUMEVANO_MIROVANJE_MS)) {
      throw odbij('Vreme računa sa portala nije između prijema zahteva i sada.');
    }
    if (await this.o.skladiste.poPfrBroju(pfrBroj)) throw odbij(`Račun ${pfrBroj} već pripada drugom zapisu.`);
    return {
      pfrBroj,
      brojac: '',
      sdcDateTime: vreme,
      ukupno: z.pripremljen.ukupno,
      porezi: z.pripremljen.porezi,
      verificationUrl: '',
      journal: '',
      requestedBy,
      signedBy,
      totalCounter: Number(brojac),
    };
  }

  /**
   * Operater potvrđuje da zapis nema svoj račun kod PU. Dovoljno je samo za tuđ nalaz. Ako je ishod slanja
   * nepoznat, a provera ne može da odgovori (bez odgovora, 401/403, promenjen identitet), traži se izričita
   * potvrda „ne postoji kod PU“ sa dokazom; ona ide u dnevnik, a zapis se proverava i dalje. Posle odluke
   * prodaja sme pod nov ključ. Ako provera ipak nađe naš račun, on se upisuje umesto odbacivanja.
   */
  async odbaci(
    kljuc: string,
    o: { operater: string; razlog: string; nalog?: string; potvrdaNePostoji?: { dokaz: string } },
  ): Promise<ZapisRacuna> {
    return this.presudi(kljuc, 'odbaceno', o, async (z, odluka, odbij) => {
      const otvoren = z.stanje === 'RECONCILING';
      // Već odbačeno (i iz druge instance): prva odluka ostaje.
      if (z.stanje === 'OTKAZAN' && z.odluka?.vrsta === 'odbaceno') return z;
      if (!otvoren && !(oslobodjen(z) && z.pokusaji > 0)) throw odbij(`Dokument je u stanju ${z.stanje}.`);
      if (otvoren && !this.jeMirovanjeProslo(z, odluka.vreme)) throw odbij('Period mirovanja posle slanja još nije istekao.');
      const dokaz = o.potvrdaNePostoji?.dokaz?.trim();
      if (o.potvrdaNePostoji && !dokaz) throw odbij('Potvrda „ne postoji kod PU“ traži dokaz.');
      const { mesto, prov } = await this.mestoZapisa(z);
      const p = await this.proveriSve(z, mesto, prov, this.rokPodBravom());
      if (p.klasa === 'NADJEN') {
        if (otvoren) return this.primeniNalaz(z, p);
        let u = z;
        for (const rez of p.nadjeni) u = await this.kasniRacun(u, rez);
        return u;
      }
      const neproverljivo = p.nejasno !== undefined || p.identitet || p.odbijen;
      if (!neproverljivo && p.klasa !== 'TUDJI') throw odbij('Odbacuje se samo tuđ nalaz ili zapis koji ne može da se proveri kod PU.');
      if (neproverljivo && !dokaz) {
        if (mozdaPotpisan(z)) {
          throw odbij(
            'Ishod slanja je nepoznat, a provera kod PU nije moguća: prihvatite broj računa sa portala PU ili potvrdite „ne postoji kod PU“ uz dokaz.',
          );
        }
        if (p.nejasno !== undefined && !this.starijeOdPraga(z, odluka.vreme)) {
          throw odbij('Provera kod PU nije dala odgovor; odbacivanje je dozvoljeno tek 24 h posle poslednjeg slanja.');
        }
      }
      const uz: ZapisToka[] = [];
      if (dokaz) {
        odluka.dokazNePostoji = dokaz;
        uz.push({ zapisId: z.id, vreme: odluka.vreme, dogadjaj: 'operater_potvrdio_ne_postoji', detalj: `${odluka.operater}: ${dokaz}` });
      }
      uz.push(this.tokOdluke(z, 'operater_odbacio', odluka, p.poruka));
      return otvoren
        ? this.upisi(prelaz(z, 'OTKAZAN', odluka.vreme, 'otkazan', { odluka, sledeciPokusaj: undefined }), uz)
        : this.azuriraj(z, 'odbaceno', { odluka }, uz);
    });
  }

  private async presudi(
    kljuc: string,
    vrsta: OdlukaOperatera['vrsta'],
    o: { operater: string; razlog: string; nalog?: string },
    posao: (z: ZapisRacuna, odluka: OdlukaOperatera, odbij: (poruka: string) => FiskalnaGreska) => Promise<ZapisRacuna>,
  ): Promise<ZapisRacuna> {
    const odbij = (poruka: string) => new FiskalnaGreska('NEDOZVOLJENA_RADNJA', poruka, { kljuc });
    const operater = o.operater?.trim();
    const razlog = o.razlog?.trim();
    if (!operater || !razlog) throw odbij('Obavezni su operater i razlog.');
    const nepoznat = () => new FiskalnaGreska('NEPOZNAT_RACUN', 'Nema zapisa za ovaj ključ.', { kljuc });
    const z0 = await this.poKljucu(kljuc);
    if (!z0) throw nepoznat();
    // Ista brava kao prodaja: odluka i noviji zahtev ili kasni nalaz za istu porudžbinu ne idu uporedo.
    return this.podBravom(z0.porudzbina ? `prodaja:${z0.porudzbina}` : `odluka:${kljuc}`, async () => {
      const z = await this.poKljucu(kljuc);
      if (!z) throw nepoznat();
      const odluka: OdlukaOperatera = { vrsta, operater, razlog, vreme: this.o.sat.sad(), ...(o.nalog ? { nalog: o.nalog } : {}) };
      this.o.log.warn('fiskal: odluka operatera', { zapis: z.id, odluka: vrsta });
      return posao(z, odluka, odbij);
    });
  }

  private tokOdluke(z: ZapisRacuna, dogadjaj: string, o: OdlukaOperatera, nalaz: string): ZapisToka {
    return { zapisId: z.id, vreme: o.vreme, dogadjaj, detalj: `${o.operater}: ${o.razlog} (${nalaz})` };
  }

  /** Veza sa PFR-om za mesto: status, stope (keš se osvežava), „važi do“ sertifikata. */
  async proveriVezu(mestoId: string): Promise<StanjeVeze> {
    const p = await this.podesavanje();
    const mesto = p.mesta.find((m) => m.id === mestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${mestoId} ne postoji.`);
    const prov = this.provajder(mesto);
    if (!prov) return { ok: false, greska: 'Izdavanje kroz Minimax nije povezano.' };
    return prov.proveriVezu(mesto);
  }

  /** Originalni račun po PFR broju; refundacija/kopija/storno samo nad našim izdatim računom. */
  protected async original(pfrBroj: string, dozvoljeneVrste: VrstaRacuna[]): Promise<ZapisRacuna & { pripremljen: PripremljenRacun; rezultat: RezultatPFR }> {
    const o = this.nas(await this.o.skladiste.poPfrBroju(pfrBroj));
    if (!o) throw new FiskalnaGreska('NEPOZNAT_RACUN', `Račun ${pfrBroj} nije poznat.`, { pfrBroj });
    if (o.provajder === 'minimax') {
      throw new FiskalnaGreska('IZDAO_MINIMAX', 'Izdao Minimax: refundacija, kopija i storno se izdaju u Minimax-u.', { pfrBroj });
    }
    if (o.stanje !== 'FISCALIZED' || !o.pripremljen || !o.rezultat) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', `Račun ${pfrBroj} nije izdat.`, { pfrBroj });
    }
    if (!dozvoljeneVrste.includes(o.vrsta)) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', `Radnja nije dozvoljena nad dokumentom vrste ${o.vrsta}.`, { pfrBroj });
    }
    return o as ZapisRacuna & { pripremljen: PripremljenRacun; rezultat: RezultatPFR };
  }

  private referenca(o: { rezultat: RezultatPFR }): Referenca {
    return { pfrBroj: o.rezultat.pfrBroj, vreme: o.rezultat.sdcDateTime };
  }

  /**
   * Refundacija (cela ili po stavkama) na istom fiskalnom mestu kao original.
   * Kod gotovine se odmah izdaje i Kopija Refundacije sa linijom za potpis kupca.
   * Vraća [refundacija] ili [refundacija, kopija].
   */
  async refundiraj(pfrBroj: string, r: OpcijeRefundacije): Promise<ZapisRacuna[]> {
    if (!r.kupac?.buyerId?.trim()) {
      throw new FiskalnaGreska('REFUNDACIJA_BEZ_KUPCA', 'Za refundaciju je obavezan ID kupca.', { pfrBroj });
    }
    const kupac = proveriKupca(r.kupac);
    const original = await this.original(pfrBroj, ['Normal', 'Training']);
    if (original.transakcija !== 'Sale') throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Refundira se samo prodaja.', { pfrBroj });
    const { kljuc, ...ostalo } = r;
    // Refundacije istog originala jedna za drugom, da dve različite ne pređu original.
    // TODO(e-most): zaključavanje originala u bazi kad radi više procesa.
    this.zahtevajNeIspravku(original);
    const refundacija = await this.brava.uRedu(this.uMapi(`original:${original.id}`), async () => {
      await this.zahtevajBezDuplikata(original, kljuc);
      const ranije = await this.ranijeRefundacije(original.id, kljuc);
      const stavke = stavkeRefundacije(original.pripremljen, vecRefundirano(ranije), r.stavke);
      const racun = izvedeniRacun(original.pripremljen, {
        vrsta: original.vrsta,
        transakcija: 'Refund',
        referenca: this.referenca(original),
        stavke,
        kupac,
        ...(r.placanja ? { placanja: r.placanja } : {}),
        ...(r.kasir ? { kasir: r.kasir } : {}),
      });
      // Dok se prethodna ne razreši, druga se ne izdaje.
      if (!(await this.poKljucu(kljuc))) this.zahtevajRazresene(ranije, 'Prethodna refundacija ovog računa nije završena.');
      return this.obradi(
        zahtevIzRacuna(kljuc, original, racun, this.o.sat.sad()),
        this.nacrtIzvedenog(original, racun, { refundiraneStavke: stavke }),
        { radnja: 'refundacija', pfrBroj, ...ostalo },
        this.samoPosleVidjenih(ranije),
      );
    });
    if (refundacija.stanje !== 'FISCALIZED' || !refundacija.pripremljen?.placanja.some((p) => p.vrsta === VrstaPlacanja.Cash)) {
      return [refundacija];
    }
    const kopija = await this.kopijaZapisa(refundacija as ZapisRacuna & { pripremljen: PripremljenRacun; rezultat: RezultatPFR }, `${kljuc}:kopija`, true);
    return [refundacija, kopija];
  }

  /** Kopija: `Copy`, ista transakcija, referenca na original. */
  async kopija(pfrBroj: string, o: { kljuc: string }): Promise<ZapisRacuna> {
    const original = await this.original(pfrBroj, ['Normal', 'Advance']);
    return this.kopijaZapisa(original, o.kljuc, false);
  }

  private kopijaZapisa(original: ZapisRacuna & { pripremljen: PripremljenRacun; rezultat: RezultatPFR }, kljuc: string, potpisKupca: boolean): Promise<ZapisRacuna> {
    const racun = izvedeniRacun(original.pripremljen, { vrsta: 'Copy', transakcija: original.transakcija, referenca: this.referenca(original) });
    return this.obradi(zahtevIzRacuna(kljuc, original, racun, this.o.sat.sad()), this.nacrtIzvedenog(original, racun, { potpisKupca }), {
      radnja: 'kopija',
      pfrBroj: original.rezultat.pfrBroj,
      potpisKupca,
    });
  }

  /**
   * Storno greškom izdatog računa: puna obrnuta transakcija sa PIB-om prodavca kao kupcem i obaveznim razlogom.
   * Za duplikat važi i za avans i refundaciju (tada je ispravka Prodaja), bez vraćanja robe i van avansnog lanca.
   * TODO(pravno): da li je ovo ispravan oblik storna i da li kod gotovine treba kopija sa potpisom.
   */
  async storno(pfrBroj: string, o: { kljuc: string; razlog: string; kasir?: string }): Promise<ZapisRacuna> {
    const razlog = o.razlog?.trim();
    if (!razlog) throw new FiskalnaGreska('STORNO_BEZ_RAZLOGA', 'Za storno je obavezan razlog.', { pfrBroj });
    const original = await this.original(pfrBroj, ['Normal', 'Training', 'Advance', 'Proforma']);
    const duplikat = original.duplikatOd !== undefined;
    if (!duplikat && (original.transakcija !== 'Sale' || (original.vrsta !== 'Normal' && original.vrsta !== 'Training'))) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Stornira se samo prodaja (ili duplikat).', { pfrBroj });
    }
    this.zahtevajNeIspravku(original);
    const transakcija: Transakcija = original.transakcija === 'Sale' ? 'Refund' : 'Sale';
    const p = await this.podesavanje();
    const mesto = p.mesta.find((m) => m.id === original.fiskalnoMestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${original.fiskalnoMestoId ?? '?'} ne postoji.`);
    return this.brava.uRedu(this.uMapi(`original:${original.id}`), async () => {
      await this.zahtevajBezDuplikata(original, o.kljuc);
      const ranije = (await this.o.skladiste.poOriginalu(original.id)).filter(
        (z) => z.transakcija === transakcija && z.vrsta !== 'Copy' && z.duplikatOd === undefined && !oslobodjen(z) && z.kljuc !== o.kljuc,
      );
      if (ranije.length) {
        throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Račun je već (delimično) refundiran; storno nije moguć.', { pfrBroj });
      }
      const stavke = stavkeRefundacije(original.pripremljen, new Map());
      const racun = izvedeniRacun(original.pripremljen, {
        vrsta: original.vrsta,
        transakcija,
        referenca: this.referenca(original),
        stavke,
        kupac: { buyerId: `10:${mesto.firma.pib}` },
        ...(o.kasir ? { kasir: o.kasir } : {}),
      });
      return this.obradi(
        zahtevIzRacuna(o.kljuc, original, racun, this.o.sat.sad()),
        this.nacrtIzvedenog(original, racun, { ...(transakcija === 'Refund' ? { refundiraneStavke: stavke } : {}), razlogStorna: razlog }),
        { radnja: 'storno', pfrBroj, razlog, kasir: o.kasir },
        this.samoPosleVidjenih([]),
      );
    });
  }

  /** Ispravka duplikata se ne ispravlja dalje: to bi opet bio promet bez robe. */
  private zahtevajNeIspravku(original: ZapisRacuna): void {
    if (original.ispravljaDuplikat !== undefined && original.duplikatOd === undefined) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Ovaj dokument je ispravka duplikata i ne stornira se.', { pfrBroj: original.rezultat?.pfrBroj });
    }
  }

  /**
   * Dok za prodaju važi i duplikat, original se ne stornira i ne refundira: roba se vraća tek kad se poništi
   * poslednji važeći račun. Ponovljen ključ prolazi (idempotentan odgovor).
   */
  private async zahtevajBezDuplikata(original: ZapisRacuna, kljuc: string): Promise<void> {
    if (original.duplikatOd !== undefined || (await this.poKljucu(kljuc))) return;
    const duplikati = await this.vazeciDuplikati(original);
    if (duplikati.length) throw this.postojiDuplikat(duplikati);
  }

  private async ranijeRefundacije(originalId: string, kljuc: string): Promise<ZapisRacuna[]> {
    return (await this.o.skladiste.poOriginalu(originalId)).filter(
      // Duplikat refundacije ne troši količinu originala (isto pravilo kao `potpunoRefundiran`).
      (z) => z.transakcija === 'Refund' && z.vrsta !== 'Copy' && z.duplikatOd === undefined && !oslobodjen(z) && z.kljuc !== kljuc,
    );
  }

  private zahtevajRazresene(zapisi: ZapisRacuna[], poruka: string): void {
    const y = zapisi.find(nerazresen);
    if (y) throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', poruka, { kljuc: y.kljuc, zapisId: y.id, stanje: y.stanje });
  }

  /**
   * Refundacije i avansni povraćaji: sledeći dokument samo posle izdatih koje smo videli pri računanju
   * ostatka. Ako je drugi proces upisao novi u međuvremenu, ostatak je zastareo → greška.
   */
  private samoPosleVidjenih(vidjeni: ZapisRacuna[]): PravilaProdaje {
    const ids = new Set(vidjeni.map((z) => z.id));
    return { smeDalje: (y) => ids.has(y.id), vrati: () => false };
  }

  private nacrtIzvedenog(original: ZapisRacuna, racun: PripremljenRacun, dodatak: Partial<Nacrt>): Nacrt {
    const n: Nacrt = { vrsta: racun.vrsta, transakcija: racun.transakcija, pripremljen: racun, originalId: original.id, ...dodatak };
    if (racun.referenca) n.referenca = racun.referenca;
    if (original.fiskalnoMestoId !== undefined) n.mestoId = original.fiskalnoMestoId;
    if (original.duplikatOd !== undefined) {
      n.bezZaliha = true;
      n.ispravljaDuplikat = original.duplikatOd;
    }
    if (original.stampa !== undefined) n.stampa = original.stampa;
    if (original.lanacId !== undefined) n.lanacId = original.lanacId;
    return n;
  }

  // ───────────────────────── Avansi ─────────────────────────

  /** Izmena lanca uvek kroz čitanje-izmenu-upis pod istom bravom. */
  private izmeniLanac(porudzbina: string, izmena: (l: AvansniLanac | undefined) => AvansniLanac | undefined): Promise<AvansniLanac | undefined> {
    return this.brava.uRedu(this.uMapi(`lanac-upis:${porudzbina}`), async () => {
      const l = await this.o.skladiste.lanacPorudzbine(porudzbina);
      const novi = izmena(l);
      if (novi) await this.o.skladiste.sacuvajLanac(novi);
      return novi;
    });
  }

  /**
   * Lanac se izvodi iz izdatih zapisa: dodaje svaki koji nedostaje (i onaj čiji je upis ranije pao)
   * i ponovo računa zatvaranje u toku. Idempotentno.
   */
  private async dopuniLanac(porudzbina: string, novi?: ZapisRacuna): Promise<void> {
    const svi = await this.o.skladiste.poLancu(idLanca(porudzbina));
    if (novi && !svi.some((z) => z.id === novi.id)) svi.push(novi);
    const izdati = svi
      .filter((z) => z.stanje === 'FISCALIZED' && z.ulogaULancu && z.pripremljen && z.rezultat && z.fiskalnoMestoId)
      .sort((a, b) => a.rezultat!.sdcDateTime.getTime() - b.rezultat!.sdcDateTime.getTime());
    await this.izmeniLanac(porudzbina, (l0) => {
      const prvi = izdati[0];
      if (!prvi) return undefined;
      const l: AvansniLanac = l0 ?? {
        id: idLanca(porudzbina),
        porudzbina,
        fiskalnoMestoId: prvi.fiskalnoMestoId!,
        dokumenti: [],
        uvezen: false,
        razlozi: [],
        ...(prvi.pripremljen?.kupac ? { kupac: prvi.pripremljen.kupac } : {}),
      };
      const nedostaju = izdati.filter((z) => !l.dokumenti.some((d) => d.zapisId === z.id));
      if (!nedostaju.length) return undefined;
      for (const z of nedostaju) {
        l.dokumenti.push(dokumentIzZapisa(z.ulogaULancu!, z.id, z.pripremljen!, z.rezultat!.pfrBroj, z.rezultat!.sdcDateTime));
      }
      const zatvoreni = new Set(izdati.filter((z) => z.ulogaULancu === 'konacni').map((z) => z.referenca?.pfrBroj));
      const uToku = izdati.filter((z) => z.ulogaULancu === 'zatvaranje' && !zatvoreni.has(z.rezultat!.pfrBroj)).at(-1);
      if (uToku) l.zatvaranjeUToku = { kljuc: uToku.kljuc.replace(/:refundacija$/, ''), refundacijaZapisId: uToku.id };
      else {
        delete l.zatvaranjeUToku;
        l.razlozi = l.razlozi.filter((r) => r.kod !== 'konacni_nije_izdat_posle_refundacije');
      }
      return l;
    });
  }

  /** Posle PFR broja dokument ulazi u lanac (i kad je izdat tek posle provere kod PU). */
  private async upisiULanac(z: ZapisRacuna): Promise<void> {
    await this.dopuniLanac(z.porudzbina, z);
  }

  private async lanac(porudzbina: string): Promise<AvansniLanac> {
    const l = await this.o.skladiste.lanacPorudzbine(porudzbina);
    if (!l) throw new FiskalnaGreska('NEPOZNAT_LANAC', `Porudžbina ${porudzbina} nema avansni lanac.`, { porudzbina });
    return l;
  }

  /** Prva uplata avansa: Advance Sale, jedan red „Avans“ po poreskoj oznaci. */
  otvoriAvans(u: UplataAvansa): Promise<ZapisRacuna> {
    return this.uplata(u, true);
  }

  /** Dodatna uplata na postojeći lanac (isto fiskalno mesto). */
  dodajUplatu(u: UplataAvansa): Promise<ZapisRacuna> {
    return this.uplata(u, false);
  }

  private uplata(ulaz: UplataAvansa, prva: boolean): Promise<ZapisRacuna> {
    const u = { ...ulaz, porudzbina: normalizujPorudzbinu(ulaz.porudzbina) };
    return this.brava.uRedu(this.uMapi(`lanac:${u.porudzbina}`), async () => {
      const osnova = { radnja: 'avans', ...u };
      await this.dopuniLanac(u.porudzbina);
      const zahtevAvansa = async (): Promise<{ zahtev: ZahtevZaRacun; lanac?: AvansniLanac }> => {
        const lanac = await this.o.skladiste.lanacPorudzbine(u.porudzbina);
        if (prva && lanac) {
          throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Porudžbina već ima avans; koristite dodajUplatu.', { porudzbina: u.porudzbina });
        }
        if (!prva && !lanac) throw new FiskalnaGreska('NEPOZNAT_LANAC', `Porudžbina ${u.porudzbina} nema avansni lanac.`);
        if (u.iznos <= 0) throw new FiskalnaGreska('ZBIR_NULA', 'Iznos avansa mora biti veći od nule.');
        const primljeno = u.placanja.reduce((s, p) => s + BigInt(p.iznos) - BigInt(p.kusur ?? 0), 0n);
        if (primljeno < BigInt(u.iznos)) throw new FiskalnaGreska('PLACANJE_NEJASNO', 'Zbir plaćanja je manji od iznosa avansa.');
        const oznake = [...new Set(u.oznakeStavki)];
        let spec: Partial<Record<PimOznaka, Para>>;
        if (u.specifikacija) {
          spec = u.specifikacija;
          const kljucevi = Object.keys(spec) as PimOznaka[];
          const zbirSpec = kljucevi.reduce((s, k) => s + BigInt(spec[k] ?? 0), 0n);
          if (kljucevi.some((k) => !oznake.includes(k)) || zbirSpec !== BigInt(u.iznos) || kljucevi.some((k) => (spec[k] ?? 0) < 0)) {
            throw new FiskalnaGreska('SPECIFIKACIJA_NE_ODGOVARA', 'Specifikacija avansa ne odgovara oznakama stavki ili iznosu.');
          }
        } else if (oznake.length === 1 && oznake[0]) {
          spec = { [oznake[0]]: u.iznos };
        } else {
          throw new FiskalnaGreska('SPECIFIKACIJA_NE_ODGOVARA', 'Porudžbina ima više poreskih oznaka: specifikacija po oznaci je obavezna.');
        }
        if (lanac) {
          const s = stanjeLanca(lanac);
          if (s.stanje === 'zatvoren') throw new FiskalnaGreska('AVANS_ZATVOREN', 'Avans je već zatvoren.', { porudzbina: u.porudzbina });
          const ukupno = u.ukupnoPorudzbine ?? lanac.ukupnoPorudzbine;
          if (ukupno !== undefined && BigInt(s.ukupnoUplaceno) + BigInt(u.iznos) > BigInt(ukupno)) {
            throw new FiskalnaGreska('AVANS_CEO_UPLACEN', 'Avans bi prešao vrednost porudžbine.', { porudzbina: u.porudzbina });
          }
        } else if (u.ukupnoPorudzbine !== undefined && u.iznos > u.ukupnoPorudzbine) {
          throw new FiskalnaGreska('AVANS_CEO_UPLACEN', 'Avans bi prešao vrednost porudžbine.', { porudzbina: u.porudzbina });
        }
        const tabela = (await this.podesavanje()).tabele.pim;
        const zahtev: ZahtevZaRacun = {
          kljucIdempotentnosti: u.kljuc,
          prodavnica: u.prodavnica,
          kanal: u.kanal,
          porudzbina: u.porudzbina,
          vremeOdluke: u.vremeOdluke,
          kasir: u.kasir,
          stavke: (Object.keys(spec) as PimOznaka[])
            .filter((k) => (spec[k] ?? 0) > 0)
            // Bez veze u tabeli zapis ionako ide na pregled (`stavka_bez_stope`); naziv je tada po kategoriji.
            .map((k) => ({ naziv: tabela[k] ? nazivAvansaZaOznaku(tabela[k], tabela) : nazivAvansa(k), kolicina: JEDAN, cena: spec[k] as Para, pimOznaka: k })),
          placanja: u.placanja,
          ocekivaniIznos: u.iznos,
          napomena: u.napomena ?? u.porudzbina,
        };
        if (u.lokacija !== undefined) zahtev.lokacija = u.lokacija;
        if (u.deo !== undefined) zahtev.deo = u.deo;
        if (u.kupac) zahtev.kupac = u.kupac;
        if (u.posTime) zahtev.posTime = u.posTime;
        return lanac ? { zahtev, lanac } : { zahtev };
      };

      // Isti ključ: bez ponovne provere (lanac se u međuvremenu promenio), samo idempotentan odgovor.
      const postojeci = await this.poKljucu(u.kljuc);
      const { zahtev, lanac } = postojeci?.zahtev ? { zahtev: postojeci.zahtev, lanac: await this.o.skladiste.lanacPorudzbine(u.porudzbina) } : await zahtevAvansa();
      const n: Nacrt = { vrsta: 'Advance', transakcija: 'Sale', ulogaULancu: 'uplata', lanacId: idLanca(u.porudzbina) };
      if (lanac) n.lanac = lanac;
      // Ista uplata pod novim ključem vraća raniju; druga sme tek kad je ranija izdata.
      const z = await this.obradi(zahtev, n, osnova, {
        smeDalje: (y) => y.ulogaULancu === 'uplata' && !istiSadrzaj(y.zahtev, zahtev),
        vrati: (y) => istiSadrzaj(y.zahtev, zahtev),
      });
      if (z.stanje === 'FISCALIZED' && u.ukupnoPorudzbine !== undefined) {
        const ukupno = u.ukupnoPorudzbine;
        await this.izmeniLanac(u.porudzbina, (l) => (l ? { ...l, ukupnoPorudzbine: ukupno } : undefined));
      }
      return z;
    });
  }

  /**
   * Zatvaranje avansa: prvo Advance Refund, pa Normal Sale sa referencom. Vraća [refundacija, konačni].
   * Refundacija odbijena ili nepoznatog ishoda → konačni se ne šalje, lanac nepromenjen.
   * Refundacija prošla, konačni ne → lanac pamti korak; ponovni poziv istim ključem šalje samo konačni.
   * TODO(sandbox): na koji dokument upućuje konačni i kako se avans vidi u plaćanjima konačnog.
   * TODO(pravno): isto; i da li refundacija avansa pri zatvaranju traži ID kupca.
   */
  zatvoriAvans(ulazPorudzbina: string, ulaz: ZatvaranjeAvansa): Promise<ZapisRacuna[]> {
    const porudzbina = normalizujPorudzbinu(ulazPorudzbina);
    const zat = { ...ulaz, zahtev: this.normalizovan(ulaz.zahtev) };
    const kljuc = zat.zahtev.kljucIdempotentnosti;
    const kR = `${kljuc}:refundacija`;
    const kK = `${kljuc}:konacni`;
    const osnova = { radnja: 'zatvaranje', porudzbina, zahtev: zat.zahtev, poslednji: zat.poslednji };
    return this.brava.uRedu(this.uMapi(`lanac:${porudzbina}`), async () => {
      // Prvo zapisi, pa lanac: dokument koji drugi proces upravo izdaje ili je u lancu, ili nije među viđenima.
      const uLancu = await this.o.skladiste.poLancu(idLanca(porudzbina));
      await this.dopuniLanac(porudzbina);
      const lanac = await this.lanac(porudzbina);
      const nacrtKonacnog = (dodatak: Partial<Nacrt>): Nacrt => ({
        vrsta: 'Normal',
        transakcija: 'Sale',
        // Mesto lanca, štampa po pravilima.
        lanac,
        lanacId: lanac.id,
        ulogaULancu: 'konacni',
        ...dodatak,
      });
      const zahtevKonacnog = { ...zat.zahtev, kljucIdempotentnosti: kK };
      const konacni = (dodatak: Partial<Nacrt>) =>
        this.obradi(zahtevKonacnog, nacrtKonacnog(dodatak), { ...osnova, deo: 'konacni' }, {
          smeDalje: (y) => y.ulogaULancu === 'konacni' && !istiSadrzaj(y.zahtev, zahtevKonacnog),
          vrati: () => false,
        });

      let ref = await this.poKljucu(kR);
      // Osim kad se nastavlja već poslat konačni: ništa nerazrešeno u lancu i isti paket nije izdat.
      const raniji = await this.poKljucu(kK);
      if (!raniji || oslobodjen(raniji) || nikadPoslat(raniji)) {
        this.zahtevajRazresene(
          uLancu.filter((z) => z.kljuc !== kR),
          'Prethodni dokument avansnog lanca nije završen; ponovite ga istim ključem.',
        );
        await this.zahtevajNovPaket(zahtevKonacnog);
      }
      // Mrtav konačni pod ovim ključem: ne sme da povuče novu refundaciju avansa.
      if (raniji && oslobodjen(raniji) && !ref && !lanac.zatvaranjeUToku) {
        throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Konačni pod ovim ključem je odbijen ili otkazan; upotrebite nov ključ.', { kljuc: kK });
      }
      if (!ref && lanac.zatvaranjeUToku) ref = await this.procitaj(lanac.zatvaranjeUToku.refundacijaZapisId);
      if (!ref) {
        const s = stanjeLanca(lanac);
        if (s.stanje === 'zatvoren') throw new FiskalnaGreska('AVANS_ZATVOREN', 'Avans je već zatvoren.', { porudzbina });
        await this.zahtevajBezDuplikataLanca(lanac);
        const p = await this.podesavanje();
        const mesto = p.mesta.find((m) => m.id === lanac.fiskalnoMestoId);
        const prov = mesto && this.provajder(mesto);
        if (!mesto || !prov) {
          return [await konacni({ zaustavi: [{ kod: 'nema_pravila', detalj: 'Fiskalno mesto avansnog lanca nije dostupno.' }] })];
        }
        // Probno sastavljanje konačnog: iznosi po oznaci pre bilo kog poziva PFR-a.
        const proba = await prov.pripremi(zat.zahtev, mesto, p.tabele, { vrsta: 'Normal', transakcija: 'Sale', bezProverePlacanja: true });
        if (!proba.ok) return [await konacni({ zaustavi: proba.razlozi })];
        const robe = poOznaciIzRacuna(proba.racun);
        const iznosi: PoOznaci = {};
        let nePoklapa = false;
        for (const [oz, pre] of Object.entries(s.preostalo)) {
          if (pre <= 0) continue;
          const roba = robe[oz] ?? (0 as Para);
          if (zat.poslednji) {
            if (roba < pre) nePoklapa = true;
            iznosi[oz] = pre;
          } else if (roba > 0) {
            iznosi[oz] = (roba < pre ? roba : pre) as Para;
          }
        }
        const ukupnoRef = Object.values(iznosi).reduce((a, b) => a + b, 0);
        if (nePoklapa || ukupnoRef <= 0) {
          return [
            await konacni({
              zaustavi: [{ kod: 'avans_ne_odgovara_konacnom', detalj: 'Konačni račun ne pokriva preostali avans po poreskim oznakama.' }],
            }),
          ];
        }
        // Kupac plaća samo ostatak: plaćanja + avans = ukupno. Proverava se pre ijednog poziva PFR-a.
        const placeno = zat.zahtev.placanja.reduce((a, x) => a + x.iznos - (x.kusur ?? 0), 0);
        if (placeno + ukupnoRef !== proba.racun.ukupno) {
          throw new FiskalnaGreska(
            'PLACANJE_NEJASNO',
            `Plaćanja konačnog računa pokrivaju samo ostatak posle avansa: ukupno ${uDecimalni(proba.racun.ukupno)}, avans ${uDecimalni(ukupnoRef as Para)}, za plaćanje ${uDecimalni((proba.racun.ukupno - ukupnoRef) as Para)}.`,
            { porudzbina, ukupno: proba.racun.ukupno, avans: ukupnoRef },
          );
        }
        const uplata = poslednjaUplata(lanac);
        const racun = racunAvansa({
          transakcija: 'Refund',
          poOznaci: iznosi,
          stope: stopeLanca(lanac),
          nazivi: naziviLanca(lanac),
          pim: p.tabele.pim,
          placanja: placanjaZaRefundaciju(lanac, ukupnoRef as Para),
          kasir: zat.zahtev.kasir,
          ...(lanac.kupac ? { kupac: lanac.kupac } : {}),
          referenca: { pfrBroj: uplata.pfrBroj, vreme: uplata.vreme },
          napomena: zat.zahtev.napomena ?? porudzbina,
        });
        ref = await this.obradi(
          this.zahtevLanca(kR, lanac, racun, zat.zahtev),
          {
            vrsta: 'Advance',
            transakcija: 'Refund',
            referenca: { pfrBroj: uplata.pfrBroj, vreme: uplata.vreme },
            mestoId: lanac.fiskalnoMestoId,
            pripremljen: racun,
            lanacId: lanac.id,
            ulogaULancu: 'zatvaranje',
          },
          { ...osnova, deo: 'refundacija' },
          this.samoPosleVidjenih(uLancu),
        );
      }
      if (ref.stanje !== 'FISCALIZED' || !ref.rezultat) return [ref];

      const kon = await konacni({
        referenca: { pfrBroj: ref.rezultat.pfrBroj, vreme: ref.rezultat.sdcDateTime },
        avans: {
          placeno: ref.rezultat.ukupno,
          pdv: ref.rezultat.porezi.reduce((a, x) => a + x.porez, 0) as Para,
          placanja: ref.pripremljen?.placanja ?? [],
        },
      });
      if (kon.stanje !== 'FISCALIZED') {
        const razlog: RazlogZaPregled = {
          kod: 'konacni_nije_izdat_posle_refundacije',
          detalj: 'Refundacija avansa je izdata, konačni račun nije; ponovite zatvaranje istim ključem.',
        };
        await this.izmeniLanac(porudzbina, (l) => (l ? { ...l, razlozi: dodajRazlog(l.razlozi, razlog) } : undefined));
      }
      return [ref, kon];
    });
  }

  /** Lanac se ne zatvara i ne refundira dok je neki njegov dokument dupliran, a duplikat nije ispravljen. */
  private async zahtevajBezDuplikataLanca(lanac: AvansniLanac): Promise<void> {
    const duplikati = await this.duplikatiLanca(lanac);
    if (duplikati.length) throw this.postojiDuplikat(duplikati);
  }

  private async duplikatiLanca(lanac: AvansniLanac): Promise<ZapisRacuna[]> {
    const svi: ZapisRacuna[] = [];
    for (const d of await this.zapisiPorudzbine(lanac.porudzbina)) {
      if (d.duplikatOd === undefined) continue;
      if ((await this.procitaj(d.duplikatOd))?.lanacId === lanac.id && !(await this.ponisten(d))) svi.push(d);
    }
    return svi;
  }

  /**
   * Pre refundacije avansa: za porudžbinu ne sme postojati prodaja koja bi bila ista kao konačni.
   * Drugi paket prolazi sam ako su stavke drugačije; inače traži `deo`.
   */
  private async zahtevajNovPaket(zahtev: ZahtevZaRacun): Promise<void> {
    const y = (await this.zapisiPorudzbine(zahtev.porudzbina)).find(
      (z) =>
        z.duplikatOd === undefined &&
        z.prodavnica === zahtev.prodavnica &&
        z.transakcija === 'Sale' &&
        z.originalId === undefined &&
        z.vrsta === 'Normal' &&
        z.kljuc !== zahtev.kljucIdempotentnosti &&
        (z.deo ?? '') === (zahtev.deo ?? '') &&
        !oslobodjen(z) &&
        !nikadPoslat(z) &&
        (nerazresen(z) || zahtev.deo !== undefined || z.ulogaULancu !== 'konacni' || istiSadrzaj(z.zahtev, zahtev)),
    );
    if (y) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Za ovu porudžbinu već postoji takav račun; za drugi paket navedite `deo`.', {
        kljuc: y.kljuc,
        zapisId: y.id,
        stanje: y.stanje,
      });
    }
  }

  /** Povraćaj avansa kupcu pre konačnog: Advance Refund, obavezan ID kupca. */
  vratiAvans(ulazPorudzbina: string, v: PovracajAvansa): Promise<ZapisRacuna> {
    const porudzbina = normalizujPorudzbinu(ulazPorudzbina);
    if (!v.kupac?.buyerId?.trim()) {
      return Promise.reject(new FiskalnaGreska('REFUNDACIJA_BEZ_KUPCA', 'Za povraćaj avansa je obavezan ID kupca.', { porudzbina }));
    }
    const kupac = proveriKupca(v.kupac);
    return this.brava.uRedu(this.uMapi(`lanac:${porudzbina}`), async () => {
      const osnova = { radnja: 'povracaj', porudzbina, ...v };
      const uLancu = await this.o.skladiste.poLancu(idLanca(porudzbina));
      await this.dopuniLanac(porudzbina);
      const lanac = await this.lanac(porudzbina);
      const postojeci = await this.poKljucu(v.kljuc);
      // Dok prethodni povraćaj ili zatvaranje nisu razrešeni, ostatak nije poznat.
      if (!postojeci) {
        this.zahtevajRazresene(uLancu, 'Prethodni dokument avansnog lanca nije završen.');
        await this.zahtevajBezDuplikataLanca(lanac);
      }
      let racun: PripremljenRacun;
      if (postojeci?.pripremljen) {
        racun = postojeci.pripremljen;
      } else {
        const s = stanjeLanca(lanac);
        if (s.stanje === 'zatvoren') throw new FiskalnaGreska('AVANS_ZATVOREN', 'Avans je već zatvoren.', { porudzbina });
        const iznosi = v.poOznaci ?? s.preostalo;
        for (const [oz, iz] of Object.entries(iznosi)) {
          if (iz < 0 || iz > (s.preostalo[oz] ?? 0)) {
            throw new FiskalnaGreska('SPECIFIKACIJA_NE_ODGOVARA', `Povraćaj po oznaci ${oz} prelazi preostali avans.`);
          }
        }
        const ukupno = Object.values(iznosi).reduce((a, b) => a + b, 0) as Para;
        if (ukupno <= 0) throw new FiskalnaGreska('ZBIR_NULA', 'Nema iznosa za povraćaj.');
        const uplata = poslednjaUplata(lanac);
        racun = racunAvansa({
          transakcija: 'Refund',
          poOznaci: iznosi,
          stope: stopeLanca(lanac),
          nazivi: naziviLanca(lanac),
          pim: (await this.podesavanje()).tabele.pim,
          placanja: v.placanja ?? placanjaZaRefundaciju(lanac, ukupno),
          kasir: v.kasir ?? 'WEB KASA',
          kupac,
          referenca: { pfrBroj: uplata.pfrBroj, vreme: uplata.vreme },
          napomena: porudzbina,
        });
        if (racun.placanja.reduce((a, p) => a + p.iznos, 0) !== racun.ukupno) {
          throw new FiskalnaGreska('PLACANJE_NEJASNO', 'Zbir plaćanja nije jednak iznosu povraćaja.');
        }
      }
      // Prodavnica i kanal iz prve uplate (uvezen lanac ih nema).
      const prva = uLancu.find((z) => z.ulogaULancu === 'uplata')?.zahtev;
      return this.obradi(
        this.zahtevLanca(v.kljuc, lanac, racun, prva ? { ...prva, vremeOdluke: this.o.sat.sad(), kasir: racun.kasir } : undefined),
        {
          vrsta: 'Advance',
          transakcija: 'Refund',
          ...(racun.referenca ? { referenca: racun.referenca } : {}),
          mestoId: lanac.fiskalnoMestoId,
          pripremljen: racun,
          lanacId: lanac.id,
          ulogaULancu: 'povracaj',
        },
        osnova,
        this.samoPosleVidjenih(uLancu),
      );
    });
  }

  private zahtevLanca(kljuc: string, lanac: AvansniLanac, r: PripremljenRacun, izvor?: ZahtevZaRacun): ZahtevZaRacun {
    const z: ZahtevZaRacun = {
      kljucIdempotentnosti: kljuc,
      prodavnica: izvor?.prodavnica ?? '',
      kanal: izvor?.kanal ?? 'sajt',
      porudzbina: lanac.porudzbina,
      vremeOdluke: izvor?.vremeOdluke ?? this.o.sat.sad(),
      kasir: r.kasir,
      stavke: r.stavke.map((s) => ({ naziv: s.naziv, kolicina: s.kolicina, cena: s.cena })),
      placanja: r.placanja.map((p) => ({ naziv: VrstaPlacanja[p.vrsta] ?? String(p.vrsta), iznos: p.iznos })),
      ocekivaniIznos: r.ukupno,
    };
    if (izvor?.lokacija !== undefined) z.lokacija = izvor.lokacija;
    if (r.kupac) z.kupac = r.kupac;
    if (r.napomena) z.napomena = r.napomena;
    return z;
  }

  /**
   * Uvoz poslednjeg avansa iz drugog sistema (CN 4.3). Zbir plaćanja mora biti jednak zbiru
   * specifikacije do pare, inače se ništa ne čuva. TODO(sandbox): prihvata li PFR referencu na račun drugog ESIR-a.
   */
  async uveziAvans(ulaz: UvozAvansa): Promise<AvansniLanac> {
    const u = { ...ulaz, porudzbina: normalizujPorudzbinu(ulaz.porudzbina) };
    const zbirSpec = Object.values(u.specifikacija).reduce((a, b) => a + BigInt(b), 0n);
    const zbirPl = u.placanja.reduce((a, p) => a + BigInt(p.iznos), 0n);
    if (zbirSpec <= 0n) throw new FiskalnaGreska('ZBIR_NULA', 'Uvezeni avans nema iznos.');
    if (zbirSpec !== zbirPl || Object.values(u.specifikacija).some((v) => v < 0)) {
      throw new FiskalnaGreska('SPECIFIKACIJA_NE_ODGOVARA', 'Zbir plaćanja nije jednak zbiru specifikacije po oznaci.');
    }
    if (u.kupac) proveriKupca(u.kupac);
    const p = await this.podesavanje();
    if (!p.mesta.some((m) => m.id === u.fiskalnoMestoId)) {
      throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${u.fiskalnoMestoId} ne postoji.`);
    }
    const kes = await this.o.skladiste.stope(u.fiskalnoMestoId);
    const stope: Record<string, number> = {};
    for (const oz of Object.keys(u.specifikacija)) {
      const s = kes && vazecaStopa(kes, oz, u.vreme);
      if (!s) throw new FiskalnaGreska('NEISPRAVNO_PODESAVANJE', `Nema važeće stope za oznaku ${oz} (proverite vezu sa PFR-om).`);
      stope[oz] = s.stopa;
      // Uvezen lanac nema nazive redova: bez veze u tabeli zatvaranje ne bi moglo, pa se odbija već uvoz.
      nazivAvansaZaOznaku(oz, p.tabele.pim);
    }
    return this.brava.uRedu(this.uMapi(`lanac:${u.porudzbina}`), async () => {
      let rezultat: AvansniLanac | undefined;
      await this.izmeniLanac(u.porudzbina, (l) => {
        if (l) throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Porudžbina već ima avansni lanac.', { porudzbina: u.porudzbina });
        rezultat = {
          id: idLanca(u.porudzbina),
          porudzbina: u.porudzbina,
          fiskalnoMestoId: u.fiskalnoMestoId,
          dokumenti: [{ vrsta: 'uvoz', pfrBroj: u.pfrBroj, vreme: u.vreme, poOznaci: { ...u.specifikacija }, placanja: u.placanja, stope }],
          uvezen: true,
          izvorniSistem: u.izvorniSistem,
          razlozi: [],
          ...(u.kupac ? { kupac: u.kupac } : {}),
          ...(u.ukupnoPorudzbine !== undefined ? { ukupnoPorudzbine: u.ukupnoPorudzbine } : {}),
        };
        return rezultat;
      });
      return rezultat as AvansniLanac;
    });
  }

  /** Brisanje uvezenog lanca: samo dok lanac nema drugih računa. */
  async obrisiUvezeniLanac(ulaz: string): Promise<void> {
    const porudzbina = normalizujPorudzbinu(ulaz);
    await this.brava.uRedu(this.uMapi(`lanac:${porudzbina}`), async () => {
      const l = await this.lanac(porudzbina);
      if (!l.uvezen) throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Briše se samo uvezen lanac.', { porudzbina });
      const racuni = (await this.o.skladiste.poLancu(l.id)).filter((z) => !oslobodjen(z));
      if (l.dokumenti.length > 1 || racuni.length) {
        throw new FiskalnaGreska('UVEZEN_LANAC_IMA_RACUNE', 'Uvezeni lanac već ima račune i ne može se obrisati.', { porudzbina });
      }
      await this.o.skladiste.obrisiLanac(l.id);
    });
  }

  /** Lanac i njegov presek (za ekran Avansi). */
  async avans(porudzbina: string): Promise<{ lanac: AvansniLanac; presek: ReturnType<typeof stanjeLanca>; duplikati: ZapisRacuna[] } | undefined> {
    const l = await this.o.skladiste.lanacPorudzbine(normalizujPorudzbinu(porudzbina));
    return l && { lanac: l, presek: stanjeLanca(l), duplikati: await this.duplikatiLanca(l) };
  }

  // ───────────────────────── Lista i stanje ─────────────────────────

  /** Lista (CN 2) sa zbirom za ceo izbor, ne samo za stranicu. TODO(e-most): zbir kao agregat u bazi. */
  async lista(filter: FilterRacuna, stranica?: Stranica): Promise<RezultatPretrage & { zbir: ZbirRacuna }> {
    const r = await this.o.skladiste.pretrazi(filter, stranica);
    const svi = await this.o.skladiste.pretrazi(filter, { od: 0, broj: Number.MAX_SAFE_INTEGER });
    return { ...r, zbir: zbirRacuna(svi.zapisi) };
  }

  /**
   * Kartica stanja (CN 7): po mestu okruženje, potpis, sertifikat; brojevi koji čekaju izdavanje,
   * za pregled i nepoznatog ishoda. Sa `proveriVezu` pita i PFR/Minimax (mreža).
   */
  async stanjeFiskalizacije(o: { proveriVezu?: boolean; pragDana?: number } = {}): Promise<StanjeFiskalizacije> {
    const p = await this.podesavanje();
    const sad = this.o.sat.sad();
    const prag = o.pragDana ?? 30; // TODO(e-most): prag upozorenja za sertifikat
    const otvoreni = await this.o.skladiste.uStanju(['RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED']);
    const mesta: StanjeMesta[] = [];
    const upozorenja: Upozorenje[] = [];
    for (const m of p.mesta) {
      const sm: StanjeMesta = { id: m.id, naziv: m.naziv, sistem: m.sistem, potpis: m.sistem === 'emost' ? m.pfr : 'minimax', zakljucano: jeZakljucano(m, p.resenjePU) };
      if (m.sistem === 'emost') {
        sm.okruzenje = m.okruzenje;
        if (m.sertifikatVaziDo) {
          const dana = Math.floor((m.sertifikatVaziDo.getTime() - sad.getTime()) / 86_400_000);
          sm.sertifikatIsticeZaDana = dana;
          if (dana < 0) upozorenja.push({ kod: 'sertifikat_istekao', mestoId: m.id, dana });
          else if (dana <= prag) upozorenja.push({ kod: 'sertifikat_istice', mestoId: m.id, dana });
        }
      }
      if (sm.zakljucano) upozorenja.push({ kod: 'mesto_zakljucano', mestoId: m.id });
      if (o.proveriVezu) {
        const v = await this.proveriVezu(m.id).catch((e: unknown) => ({ ok: false, greska: e instanceof Error ? e.message : 'greška' }));
        sm.veza = v.ok;
        if (!v.ok) upozorenja.push({ kod: 'veza', mestoId: m.id });
      }
      mesta.push(sm);
    }
    const broj = (stanja: ZapisRacuna['stanje'][]) => otvoreni.filter((z) => stanja.includes(z.stanje)).length;
    const cekaIzdavanje = broj(['RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED']);
    const zaPregled = broj(['ZA_PREGLED']);
    const ishodNepoznat = broj(['OUTCOME_UNKNOWN', 'RECONCILING']);
    if (cekaIzdavanje) upozorenja.push({ kod: 'ceka_izdavanje', broj: cekaIzdavanje });
    if (zaPregled) upozorenja.push({ kod: 'za_pregled', broj: zaPregled });
    if (ishodNepoznat) upozorenja.push({ kod: 'ishod_nepoznat', broj: ishodNepoznat });
    return { mesta, cekaIzdavanje, zaPregled, ishodNepoznat, upozorenja };
  }

  /** Zapis i dnevnik (za ekran detalja). */
  async zapis(kljuc: string): Promise<ZapisRacuna | undefined> {
    return this.poKljucu(kljuc);
  }
}
