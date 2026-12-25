import { idLanca, type AvansniLanac, type UvozAvansa } from '../domen/avans.js';
import type { Para } from '../domen/novac.js';
import type { PimOznaka } from '../domen/tipovi.js';
import type { PlacanjeZahteva } from '../domen/zahtev.js';
import { vazecaStopa } from '../mapiranje/poreske-oznake.js';
import {
  dokumentIzZapisa,
  nazivAvansa,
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
import type { ZapisRacuna } from '../domen/zapis.js';
import type { IshodPoziva, IshodProvere, RezultatPFR } from '../pfr/pfr-connector.js';
import { noviIdZapisa, requestIdZaPokusaj } from '../pfr/request-id.js';
import type { Logger } from '../portovi/log.js';
import type { Dogadjaj, Outbox, VrstaDogadjaja } from '../portovi/outbox.js';
import type { Clock } from '../portovi/sat.js';
import type { Skladiste } from '../portovi/skladiste.js';
import type { FiscalProvider, StanjeVeze } from '../provajderi/fiscal-provider.js';
import { proveriDoPare } from '../racun/provera-iznosa.js';
import type { OpcijeSastavljanja, PripremljenRacun, Referenca, Tabele } from '../racun/sastavljanje.js';
import { izaberiFiskalnoMesto } from '../rutiranje/pravila.js';
import { Brava, hesTela, PosloviUToku } from './idempotentnost.js';
import { stavkeRefundacije, vecRefundirano, izvedeniRacun, zahtevIzRacuna, type StavkaRefundacije } from './refundacija.js';
import { dodajRazlog, prelaz, type Prelaz } from './stanja.js';
import { JEDAN_KOMAD as JEDAN } from '../domen/kolicina.js';
import { razduziZalihe, type Magacin } from './zalihe.js';
import {
  istiSadrzaj,
  kljucProdaje,
  krajSlanja,
  nerazresen,
  nikadPoslat,
  oslobodjen,
  sviRequestIdovi,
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
}

export interface OpcijeIzdavanja {
  vrsta?: Extract<VrstaRacuna, 'Normal' | 'Proforma' | 'Advance'>;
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
}

/** Šta kad je prodaju već zauzeo zapis pod drugim ključem. */
interface PravilaProdaje {
  /** Sme li, uz već izdat `y`, još jedan dokument iste vrste (druga rata, paket, delimična refundacija). */
  smeDalje?: (y: ZapisRacuna) => boolean;
  /** Vraća se postojeći zapis (podrazumevano), ili greška. */
  vrati?: (y: ZapisRacuna) => boolean;
}

type ZauzetaProdaja = { id: string; zapis?: ZapisRacuna } | { tudji: ZapisRacuna };

type ProveraSvih =
  | { klasa: 'NADJEN'; rezultat: RezultatPFR; visak: RezultatPFR[] }
  | { klasa: 'TUDJI'; poruka: string }
  | { klasa: 'NEJASNO'; poruka: string }
  | { klasa: 'NE_POSTOJI' };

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
const PODRAZUMEVANO_OGRANICENJE = { najvisePokusaja: 10, najvecaStarostMs: 2 * 60 * 60_000 };
const RAZLOG_OGRANICENJA: RazlogZaPregled = {
  kod: 'ogranicenje_ponavljanja',
  detalj: 'Previše pokušaja ili je zahtev prestar; ne šalje se ponovo. Proveriti kod PU pa otkazati.',
};
/** Kodovi koje konektor baca sigurno pre slanja; sve ostalo je nepoznat ishod. */
const ODBIJEN_PRE_SLANJA: readonly string[] = ['LPFR_USKORO', 'NEPOZNATO_MESTO'];

/** Srce jezgra: idempotentno izdavanje, stanja, ponavljanje, provera kod PU, outbox. */
export class FiscalService {
  protected readonly o: OpcijeServisa;
  protected readonly poslovi = new PosloviUToku();
  protected readonly brava = new Brava();

  constructor(o: OpcijeServisa) {
    this.o = o;
  }

  /** Promet (ili predračun, avans) po pravilima. Isti ključ i isto telo → isti zapis, bez novog poziva PFR-a. */
  izdaj(zahtev: ZahtevZaRacun, opcije: OpcijeIzdavanja = {}): Promise<ZapisRacuna> {
    return this.obradi(zahtev, { vrsta: opcije.vrsta ?? 'Normal', transakcija: opcije.transakcija ?? 'Sale' });
  }

  /** Zajednički tok za sve dokumente. Rezervacija ključa i prodaje je pre svakog poziva PFR-a. */
  protected obradi(zahtev: ZahtevZaRacun, n: Nacrt, osnovaHesa?: unknown, prodaja: PravilaProdaje = {}): Promise<ZapisRacuna> {
    const kljuc = zahtev.kljucIdempotentnosti;
    const { lanac: _lanac, ...nacrtZaHes } = n;
    const hes = hesTela(osnovaHesa ?? { zahtev, nacrt: nacrtZaHes });
    return this.poslovi.pokreni(this.uMapi(kljuc), hes, async () => {
      const noviId = noviIdZapisa();
      const rez = await this.o.skladiste.rezervisiKljuc(kljuc, hes, noviId);
      if (!rez.nov && rez.hesTela !== hes) {
        throw new FiskalnaGreska('KLJUC_DRUGO_TELO', 'Isti ključ je već upotrebljen za drugi zahtev.', { kljuc });
      }
      let id = rez.nov ? noviId : rez.zapisId;
      let postojeci = await this.procitaj(id);
      // Zapis pod ovim id-om mogao je posle pada da preuzme drugi ključ: on se samo vraća, ne obrađuje.
      if (postojeci && postojeci.kljuc !== kljuc) return this.tudjiZapis(postojeci, zahtev, prodaja);
      if (!postojeci) {
        // Nov zahtev, ili je pad ostavio ključ bez zapisa (tada ništa nije poslato).
        const p = await this.zauzmiProdaju(zahtev, n, id, prodaja);
        if ('tudji' in p) return this.tudjiZapis(p.tudji, zahtev, prodaja);
        id = p.id;
        postojeci = p.zapis;
      }
      try {
        if (!postojeci) return await this.pripremiIPosalji(await this.noviZapis(id, zahtev, n, hes), zahtev, n);
        if (postojeci.stanje === 'ZA_PREGLED') {
          // Ništa nije poslato PFR-u: posle ispravke podešavanja sme ponovo kroz pripremu.
          const z = await this.upisi(prelaz(postojeci, 'RECEIVED', this.o.sat.sad(), 'ponovna_priprema', { razlozi: [] }));
          return await this.pripremiIPosalji(z, zahtev, n);
        }
        // RECEIVED bez ijednog slanja: prekinut posao, nastavlja se po sačuvanom (uključujući zabranu slanja).
        if (postojeci.stanje === 'RECEIVED' && postojeci.pokusaji === 0) {
          return await this.pripremiIPosalji(postojeci, postojeci.zahtev ?? zahtev, await this.nacrtIzZapisa(postojeci));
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

  /** Prodaju drži zapis pod drugim ključem: vraća se on, ili greška kad bi to zavaralo pozivaoca. */
  private tudjiZapis(y: ZapisRacuna, zahtev: ZahtevZaRacun, pravila: PravilaProdaje): ZapisRacuna {
    if (pravila.vrati && !pravila.vrati(y)) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Prethodni dokument za istu prodaju nije završen ili je već izdat.', {
        porudzbina: zahtev.porudzbina,
        kljuc: y.kljuc,
        zapisId: y.id,
        stanje: y.stanje,
      });
    }
    return y;
  }

  private get org(): string {
    return this.o.organizationId ?? '';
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
   * odbijen ili otkazan (nova generacija), a sledeće mesto se otvara samo kad to pravila dozvole.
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
      if (oslobodjen(y)) {
        // Posle odbijenog sertifikata prvo GET starim RequestId-em.
        if (y.pokusajiSlanja?.some((p) => p.proveriPreNovog)) {
          const { mesto: m, prov } = await this.mestoZapisa(y);
          if ((await this.proveriSve(y, m, prov)).klasa !== 'NE_POSTOJI') return { tudji: y };
        }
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
    if (n.ulogaULancu !== undefined) z.ulogaULancu = n.ulogaULancu;
    // Sve što treba da se posao nastavi posle pada.
    if (n.zaustavi?.length) z.zaustavi = n.zaustavi;
    if (n.mestoId !== undefined) z.fiskalnoMestoId = n.mestoId;
    if (n.pripremljen !== undefined) {
      z.pripremljen = n.pripremljen;
      z.ukupno = n.pripremljen.ukupno;
      if (n.stampa !== undefined) z.stampa = n.stampa;
    }
    await this.o.skladiste.sacuvaj(z);
    await this.o.skladiste.dodajTok({ zapisId: id, vreme: sad, dogadjaj: 'primljen', uStanje: 'RECEIVED' });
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
    const opcije: OpcijeSastavljanja = { vrsta: n.vrsta === 'Training' ? 'Normal' : n.vrsta, transakcija: n.transakcija };
    if (n.referenca) opcije.referenca = n.referenca;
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

  /** Jedno slanje PFR-u sa novim RequestId-em; pokušaj se upisuje pre poziva; stanje po klasi ishoda. */
  private async posalji(z: ZapisRacuna, mesto: FiskalnoMesto, prov: FiscalProvider): Promise<ZapisRacuna> {
    if (!z.pripremljen || !z.zahtev) throw new FiskalnaGreska('NEDOZVOLJEN_PRELAZ', `Zapis ${z.id} nema pripremljen račun.`);
    const pripremljen = z.pripremljen;
    const pocetak = this.o.sat.sad();
    const broj = (z.pokusajiSlanja?.length ?? z.pokusaji) + 1;
    const uid = (mesto.sistem === 'emost' ? mesto.jid : undefined) ?? mesto.id;
    const requestId = requestIdZaPokusaj(this.org, uid, z.kljuc, z.id, broj);
    z = await this.upisi(
      prelaz(z, 'SUBMITTING', pocetak, 'slanje', {
        pokusaji: z.pokusaji + 1,
        requestId,
        pokusajiSlanja: [...(z.pokusajiSlanja ?? []), { broj, requestId, pocetak, rokMs: this.o.rokSlanjaMs ?? PODRAZUMEVANI_ROK_SLANJA_MS }],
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
    const sad = this.o.sat.sad();
    // Dok je poziv trajao, oporavak je mogao da pomeri zapis: ishod se primenjuje na tekuće stanje.
    const tekuci = (await this.procitaj(z.id)) ?? z;
    const proveriPreNovog = ishod.klasa === 'SERTIFIKAT' && ishod.httpStatus !== undefined;
    const klasa = ishod.klasa;
    const pokusajiSlanja = (tekuci.pokusajiSlanja ?? []).map((x) =>
      x.requestId === requestId ? { ...x, kraj: sad, klasa, ...(proveriPreNovog ? { proveriPreNovog } : {}) } : x,
    );
    if (tekuci.stanje !== 'SUBMITTING') {
      return ishod.klasa === 'IZDAT' ? this.kasniOdgovor(tekuci, ishod.rezultat, pokusajiSlanja) : tekuci;
    }
    z = tekuci;

    switch (ishod.klasa) {
      case 'IZDAT':
        return this.izdato(z, ishod.rezultat, 'izdat', { pokusajiSlanja });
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

  /** Odgovor „izdat“ za zapis koji je u međuvremenu promenio stanje. */
  private async kasniOdgovor(z: ZapisRacuna, rez: RezultatPFR, pokusajiSlanja: ZapisRacuna['pokusajiSlanja']): Promise<ZapisRacuna> {
    if (z.stanje === 'RECONCILING') return this.izdato(z, rez, 'izdat', { pokusajiSlanja });
    if (z.stanje === 'OUTCOME_UNKNOWN' || z.stanje === 'NOT_FISCALIZED') {
      const u = await this.upisi(prelaz(z, 'RECONCILING', this.o.sat.sad(), 'za_proveru'));
      return this.izdato(u, rez, 'izdat', { pokusajiSlanja });
    }
    if (z.stanje === 'OTKAZAN') {
      const razlozi = dodajRazlog(z.razlozi, { kod: 'duplikat_kod_pu', detalj: `Otkazan dokument je ipak izdat (${rez.pfrBroj}); proveriti storno.` });
      const r = await this.izdato({ ...z, razlozi }, rez, 'izdat_posle_otkazivanja', { pokusajiSlanja });
      await this.objaviGresku(r);
      return r;
    }
    if (z.rezultat?.pfrBroj !== rez.pfrBroj) await this.zabeleziDuplikat(z, rez);
    return z;
  }

  /**
   * Drugi račun kod PU za isti dokument: dobija svoj zapis (da se vidi u žurnalu i može stornirati)
   * i upozorenje. Ne razdužuje zalihe i ne ulazi u avansni lanac.
   */
  private async zabeleziDuplikat(z: ZapisRacuna, rez: RezultatPFR): Promise<void> {
    if (await this.o.skladiste.poPfrBroju(rez.pfrBroj)) return;
    const sad = this.o.sat.sad();
    const kljuc = `${z.kljuc}:duplikat:${rez.pfrBroj}`;
    const noviId = noviIdZapisa();
    const rezervacija = await this.o.skladiste.rezervisiKljuc(kljuc, z.hesTela, noviId);
    const id = rezervacija.nov ? noviId : rezervacija.zapisId;
    const { lanacId: _l, ulogaULancu: _u, pokusajiSlanja: _p, sledeciPokusaj: _s, nePostojiOd: _n, ...osnova } = z;
    const d: ZapisRacuna = {
      ...osnova,
      id,
      kljuc,
      stanje: 'FISCALIZED',
      rezultat: this.saNasomOsnovicom(z, rez),
      razlozi: [{ kod: 'duplikat_kod_pu', detalj: `Drugi račun za isti dokument (zapis ${z.id}); potreban storno.` }],
      kreiran: sad,
      azuriran: sad,
      verzija: 1,
    };
    await this.o.skladiste.sacuvaj(d);
    await this.o.skladiste.dodajTok({ zapisId: id, vreme: sad, dogadjaj: 'duplikat', uStanje: 'FISCALIZED', detalj: rez.pfrBroj });
    await this.o.skladiste.dodajTok({ zapisId: id, vreme: sad, dogadjaj: 'dovrsen' });
    this.o.log.error('fiskal: DUPLIKAT kod PU', { zapis: z.id, duplikat: id });
    await this.objaviGresku(d);
  }

  private saNasomOsnovicom(z: ZapisRacuna, rez: RezultatPFR): RezultatPFR {
    const nasi = new Map((z.pripremljen?.porezi ?? []).map((p) => [p.oznaka, p.osnovica]));
    return { ...rez, porezi: rez.porezi.map((p) => ({ ...p, osnovica: nasi.get(p.oznaka) ?? p.osnovica })) };
  }

  /** Posle PFR broja: provera do pare, osnovica iz našeg računa, događaj i lanac. */
  private async izdato(z: ZapisRacuna, rez: RezultatPFR, dogadjaj: string, izmene: Partial<ZapisRacuna> = {}): Promise<ZapisRacuna> {
    const { brojUMinimaxu, ...cist } = rez as RezultatPFR & { brojUMinimaxu?: string };
    const rezultat = this.saNasomOsnovicom(z, cist);
    let razlozi = z.razlozi.filter((r) => r.kod !== 'ishod_nepoznat' && r.kod !== 'tudji_racun' && r.kod !== 'ogranicenje_ponavljanja');
    if (z.ukupno !== undefined) {
      const raz = proveriDoPare(rezultat.ukupno, z.ukupno, 'Iznos iz PFR-a');
      if (raz) razlozi = dodajRazlog(razlozi, raz);
    }
    const r = await this.upisi(
      prelaz(z, 'FISCALIZED', this.o.sat.sad(), dogadjaj, { ...izmene, rezultat, razlozi, ...(brojUMinimaxu ? { brojUMinimaxu } : {}) }, rezultat.pfrBroj),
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

  protected async upisi(p: Prelaz): Promise<ZapisRacuna> {
    await this.o.skladiste.sacuvaj(p.zapis);
    await this.o.skladiste.dodajTok(p.tok);
    this.o.log.info('fiskal: prelaz', { zapis: p.zapis.id, iz: p.tok.izStanja ?? '', u: p.zapis.stanje, dogadjaj: p.tok.dogadjaj });
    return p.zapis;
  }

  /** Izmena bez promene stanja (npr. pripremljen račun); i ona ide u dnevnik. */
  protected async azuriraj(z: ZapisRacuna, dogadjaj: string, izmene: Partial<ZapisRacuna>): Promise<ZapisRacuna> {
    const sad = this.o.sat.sad();
    const novi: ZapisRacuna = { ...z, ...izmene, id: z.id, kljuc: z.kljuc, stanje: z.stanje, azuriran: sad, verzija: z.verzija + 1 };
    await this.o.skladiste.sacuvaj(novi);
    await this.o.skladiste.dodajTok({ zapisId: z.id, vreme: sad, dogadjaj });
    return novi;
  }

  private vrstaDogadjaja(z: ZapisRacuna): VrstaDogadjaja {
    if (z.transakcija === 'Sale') return 'racun.fiskalizovan';
    return z.razlogStorna !== undefined ? 'storno.izvrsen' : 'refundacija.izvrsena';
  }

  // TODO(e-most): `sacuvaj` i `objavi` u istoj transakciji baze (pravi outbox); do tada ih spaja oporavak.
  private async objaviIzdat(z: ZapisRacuna): Promise<void> {
    // Kopija nije nov promet, a refundacija avansa pri zatvaranju nije povraćaj novca:
    // nijedna ne sme da pokrene ni zalihe ni isplatu.
    if (z.vrsta === 'Copy' || z.ulogaULancu === 'zatvaranje') return;
    const vrsta = this.vrstaDogadjaja(z);
    const pfrBroj = z.rezultat?.pfrBroj ?? z.id;
    const d: Dogadjaj = {
      kljuc: `${pfrBroj}:${vrsta}`,
      vrsta,
      zapisId: z.id,
      porudzbina: z.porudzbina,
      pfrBroj,
      stavke: (z.pripremljen?.stavke ?? []).map((s) => ({ naziv: s.naziv, ...(s.sifra !== undefined ? { sifra: s.sifra } : {}), kolicina: s.kolicina, ukupno: s.ukupno })),
      razduziZalihe: razduziZalihe({
        provajder: z.provajder,
        vrsta: z.vrsta,
        transakcija: z.transakcija,
        kanal: z.kanal,
        magacin: this.o.magacin({ prodavnica: z.prodavnica, kanal: z.kanal, ...(z.lokacija !== undefined ? { lokacija: z.lokacija } : {}) }),
      }),
    };
    if (z.organizationId !== undefined) d.organizationId = z.organizationId;
    if (z.lokacija !== undefined) d.lokacija = z.lokacija;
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

  /** GET po svim RequestId-evima zapisa. „Ne postoji“ samo ako tako kaže svaki. */
  private async proveriSve(z: ZapisRacuna, mesto: FiskalnoMesto, prov: FiscalProvider): Promise<ProveraSvih> {
    const nadjeni: RezultatPFR[] = [];
    let nejasno: string | undefined;
    let tudji: string | undefined;
    for (const requestId of sviRequestIdovi(z)) {
      let i: IshodProvere;
      try {
        i = await prov.proveri(mesto, requestId);
      } catch (e) {
        i = { klasa: 'NEJASNO', poruka: e instanceof Error ? e.message : 'greška provere' };
      }
      if (i.klasa === 'NEJASNO') nejasno = i.poruka;
      if (i.klasa !== 'NADJEN') continue;
      const rez = i.rezultat;
      const zasto = zastoNijeNas(z, mesto, rez);
      const drugi = await this.o.skladiste.poPfrBroju(rez.pfrBroj);
      if (zasto || (drugi && drugi.id !== z.id)) tudji = `${rez.pfrBroj}: ${zasto ?? 'već pripada drugom zapisu'}`;
      else if (!nadjeni.some((x) => x.pfrBroj === rez.pfrBroj)) nadjeni.push(rez);
    }
    const [prvi, ...visak] = nadjeni;
    if (prvi) return { klasa: 'NADJEN', rezultat: prvi, visak };
    if (tudji) return { klasa: 'TUDJI', poruka: tudji };
    return nejasno !== undefined ? { klasa: 'NEJASNO', poruka: nejasno } : { klasa: 'NE_POSTOJI' };
  }

  /** Primena nalaza sa PU na zapis u RECONCILING (osim „ne postoji“). */
  private async primeniNalaz(z: ZapisRacuna, p: Exclude<ProveraSvih, { klasa: 'NE_POSTOJI' }>): Promise<ZapisRacuna> {
    switch (p.klasa) {
      case 'NADJEN': {
        for (const v of p.visak) await this.zabeleziDuplikat(z, v);
        const razlozi = p.visak.length
          ? dodajRazlog(z.razlozi, { kod: 'duplikat_kod_pu', detalj: `Kod PU postoji još računa za ovaj dokument: ${p.visak.map((v) => v.pfrBroj).join(', ')}.` })
          : z.razlozi;
        return this.izdato({ ...z, razlozi }, p.rezultat, 'nadjen_kod_pu');
      }
      case 'TUDJI': {
        const razlog: RazlogZaPregled = { kod: 'tudji_racun', detalj: `Račun nađen kod PU nije prihvaćen (${p.poruka}).` };
        if (z.razlozi.some((r) => r.kod === razlog.kod && r.detalj === razlog.detalj)) return z;
        const r = await this.azuriraj(z, 'tudji_racun', { razlozi: dodajRazlog(z.razlozi, razlog) });
        this.o.log.error('fiskal: nađen račun nije naš', { zapis: z.id });
        await this.objaviGresku(r);
        return r;
      }
      case 'NEJASNO':
        await this.o.skladiste.dodajTok({ zapisId: z.id, vreme: this.o.sat.sad(), dogadjaj: 'provera_nejasna', detalj: p.poruka });
        return z;
    }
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
        await this.objaviGresku(r);
        return r;
      }
      return this.upisi(
        prelaz(z, 'NOT_FISCALIZED', sad, 'ne_postoji_kod_pu', {
          razlozi: z.razlozi.filter((r) => r.kod !== 'ishod_nepoznat'),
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
    for (const z0 of cekaju) {
      const r = await this.bezPrekida(z0, async () => {
        const z = await this.procitaj(z0.id);
        if (!z || z.stanje !== 'NOT_FISCALIZED') return z;
        const { mesto, prov } = await this.mestoZapisa(z);
        if (z.pokusaji > 0) {
          const p = await this.proveriSve(z, mesto, prov);
          if (p.klasa === 'NADJEN' || p.klasa === 'TUDJI') {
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
          return this.zaPregled(z, [{ kod: 'ogranicenje_ponavljanja', detalj: 'Zahtev je prekinut i prestar; proverite pre ponovnog izdavanja.' }]);
        }
        nastavljeno++;
        return this.pripremiIPosalji(z, z.zahtev, await this.nacrtIzZapisa(z));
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
        if (z.stanje === 'RECONCILING' && (!prvaProvera || sad.getTime() - prvaProvera.getTime() < this.mirovanje)) {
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
    const refundacija = await this.brava.uRedu(this.uMapi(`original:${original.id}`), async () => {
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
   * Storno greškom izdatog računa: puna refundacija sa PIB-om prodavca kao kupcem i obaveznim razlogom.
   * TODO(pravno): da li je ovo ispravan oblik storna i da li kod gotovine treba kopija sa potpisom.
   */
  async storno(pfrBroj: string, o: { kljuc: string; razlog: string; kasir?: string }): Promise<ZapisRacuna> {
    const razlog = o.razlog?.trim();
    if (!razlog) throw new FiskalnaGreska('STORNO_BEZ_RAZLOGA', 'Za storno je obavezan razlog.', { pfrBroj });
    const original = await this.original(pfrBroj, ['Normal', 'Training']);
    if (original.transakcija !== 'Sale') throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Stornira se samo prodaja.', { pfrBroj });
    const p = await this.podesavanje();
    const mesto = p.mesta.find((m) => m.id === original.fiskalnoMestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${original.fiskalnoMestoId ?? '?'} ne postoji.`);
    return this.brava.uRedu(this.uMapi(`original:${original.id}`), async () => {
      const ranije = await this.ranijeRefundacije(original.id, o.kljuc);
      if (ranije.length) {
        throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Račun je već (delimično) refundiran; storno nije moguć.', { pfrBroj });
      }
      const stavke = stavkeRefundacije(original.pripremljen, new Map());
      const racun = izvedeniRacun(original.pripremljen, {
        vrsta: original.vrsta,
        transakcija: 'Refund',
        referenca: this.referenca(original),
        stavke,
        kupac: { buyerId: `10:${mesto.firma.pib}` },
        ...(o.kasir ? { kasir: o.kasir } : {}),
      });
      return this.obradi(
        zahtevIzRacuna(o.kljuc, original, racun, this.o.sat.sad()),
        this.nacrtIzvedenog(original, racun, { refundiraneStavke: stavke, razlogStorna: razlog }),
        { radnja: 'storno', pfrBroj, razlog, kasir: o.kasir },
        this.samoPosleVidjenih([]),
      );
    });
  }

  private async ranijeRefundacije(originalId: string, kljuc: string): Promise<ZapisRacuna[]> {
    return (await this.o.skladiste.poOriginalu(originalId)).filter(
      (z) => z.transakcija === 'Refund' && z.vrsta !== 'Copy' && !oslobodjen(z) && z.kljuc !== kljuc,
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

  private uplata(u: UplataAvansa, prva: boolean): Promise<ZapisRacuna> {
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
            .map((k) => ({ naziv: nazivAvansa(tabela[k] ?? k), kolicina: JEDAN, cena: spec[k] as Para, pimOznaka: k })),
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
  zatvoriAvans(porudzbina: string, zat: ZatvaranjeAvansa): Promise<ZapisRacuna[]> {
    const kljuc = zat.zahtev.kljucIdempotentnosti;
    const kR = `${kljuc}:refundacija`;
    const kK = `${kljuc}:konacni`;
    const osnova = { radnja: 'zatvaranje', porudzbina, zahtev: zat.zahtev, poslednji: zat.poslednji };
    return this.brava.uRedu(this.uMapi(`lanac:${porudzbina}`), async () => {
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

      const uLancu = await this.o.skladiste.poLancu(lanac.id);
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
        const p = await this.podesavanje();
        const mesto = p.mesta.find((m) => m.id === lanac.fiskalnoMestoId);
        const prov = mesto && this.provajder(mesto);
        if (!mesto || !prov) {
          return [await konacni({ zaustavi: [{ kod: 'nema_pravila', detalj: 'Fiskalno mesto avansnog lanca nije dostupno.' }] })];
        }
        // Probno sastavljanje konačnog: iznosi po oznaci pre bilo kog poziva PFR-a.
        const proba = await prov.pripremi(zat.zahtev, mesto, p.tabele, { vrsta: 'Normal', transakcija: 'Sale' });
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
        const uplata = poslednjaUplata(lanac);
        const racun = racunAvansa({
          transakcija: 'Refund',
          poOznaci: iznosi,
          stope: stopeLanca(lanac),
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

      const kon = await konacni({ referenca: { pfrBroj: ref.rezultat.pfrBroj, vreme: ref.rezultat.sdcDateTime } });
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

  /**
   * Pre refundacije avansa: za porudžbinu ne sme postojati prodaja koja bi bila ista kao konačni.
   * Drugi paket prolazi sam ako su stavke drugačije; inače traži `deo`.
   */
  private async zahtevajNovPaket(zahtev: ZahtevZaRacun): Promise<void> {
    const sve = await this.o.skladiste.pretrazi({ tekst: zahtev.porudzbina }, { od: 0, broj: Number.MAX_SAFE_INTEGER });
    const y = sve.zapisi.find(
      (z) =>
        z.porudzbina === zahtev.porudzbina &&
        z.prodavnica === zahtev.prodavnica &&
        z.transakcija === 'Sale' &&
        (z.vrsta === 'Normal' || z.vrsta === 'Training') &&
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
  vratiAvans(porudzbina: string, v: PovracajAvansa): Promise<ZapisRacuna> {
    if (!v.kupac?.buyerId?.trim()) {
      return Promise.reject(new FiskalnaGreska('REFUNDACIJA_BEZ_KUPCA', 'Za povraćaj avansa je obavezan ID kupca.', { porudzbina }));
    }
    const kupac = proveriKupca(v.kupac);
    return this.brava.uRedu(this.uMapi(`lanac:${porudzbina}`), async () => {
      const osnova = { radnja: 'povracaj', porudzbina, ...v };
      await this.dopuniLanac(porudzbina);
      const lanac = await this.lanac(porudzbina);
      const uLancu = await this.o.skladiste.poLancu(lanac.id);
      const postojeci = await this.poKljucu(v.kljuc);
      // Dok prethodni povraćaj ili zatvaranje nisu razrešeni, ostatak nije poznat.
      if (!postojeci) this.zahtevajRazresene(uLancu, 'Prethodni dokument avansnog lanca nije završen.');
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
  async uveziAvans(u: UvozAvansa): Promise<AvansniLanac> {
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
  async obrisiUvezeniLanac(porudzbina: string): Promise<void> {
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
  async avans(porudzbina: string): Promise<{ lanac: AvansniLanac; presek: ReturnType<typeof stanjeLanca> } | undefined> {
    const l = await this.o.skladiste.lanacPorudzbine(porudzbina);
    return l && { lanac: l, presek: stanjeLanca(l) };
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
