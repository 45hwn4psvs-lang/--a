import type { AvansniLanac } from '../domen/avans.js';
import { FiskalnaGreska, jeFiskalnaGreska } from '../domen/greske.js';
import { jeZakljucano, type FiskalnoMesto, type ResenjePU } from '../domen/fiskalno-mesto.js';
import type { Pravilo } from '../domen/pravilo.js';
import { VrstaPlacanja, type Placanje, type RazlogZaPregled, type Stampa, type Transakcija, type VrstaRacuna } from '../domen/tipovi.js';
import type { Kupac } from '../domen/zahtev.js';
import { proveriKupca } from '../racun/kupac.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { ZapisRacuna } from '../domen/zapis.js';
import type { IshodPoziva, RezultatPFR } from '../pfr/pfr-connector.js';
import { requestIdIzKljuca } from '../pfr/request-id.js';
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
import { razduziZalihe, type Magacin } from './zalihe.js';

/** Podešavanje koje e-most čita iz svoje baze (CN 1). */
export interface Podesavanje {
  mesta: FiskalnoMesto[];
  pravila: Pravilo[];
  resenjePU?: ResenjePU;
  tabele: Tabele;
}

export interface OpcijeServisa {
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

const PODRAZUMEVANO_PONAVLJANJE = { pocetnoMs: 30_000, najviseMs: 60 * 60_000 };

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

  /** Zajednički tok za sve dokumente. Rezervacija ključa je pre svakog poziva PFR-a. */
  protected obradi(zahtev: ZahtevZaRacun, n: Nacrt, osnovaHesa?: unknown): Promise<ZapisRacuna> {
    const kljuc = zahtev.kljucIdempotentnosti;
    const { lanac: _lanac, ...nacrtZaHes } = n;
    const hes = hesTela(osnovaHesa ?? { zahtev, nacrt: nacrtZaHes });
    return this.poslovi.pokreni(kljuc, hes, async () => {
      const requestId = requestIdIzKljuca(kljuc);
      const id = requestId;
      const sad = this.o.sat.sad();
      const rez = await this.o.skladiste.rezervisiKljuc(kljuc, hes, id);
      let z: ZapisRacuna;
      if (!rez.nov) {
        if (rez.hesTela !== hes) {
          throw new FiskalnaGreska('KLJUC_DRUGO_TELO', 'Isti ključ je već upotrebljen za drugi zahtev.', { kljuc });
        }
        const postojeci = await this.o.skladiste.procitaj(rez.zapisId);
        if (!postojeci) throw new FiskalnaGreska('U_OBRADI', 'Zahtev sa ovim ključem je u obradi.', { kljuc });
        if (postojeci.stanje !== 'ZA_PREGLED') return postojeci;
        // Ništa nije poslato PFR-u: posle ispravke podešavanja sme ponovo kroz pripremu.
        z = await this.upisi(prelaz(postojeci, 'RECEIVED', sad, 'ponovna_priprema', { razlozi: [] }));
      } else {
        z = {
          id,
          kljuc,
          hesTela: hes,
          requestId,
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
        if (zahtev.lokacija !== undefined) z.lokacija = zahtev.lokacija;
        if (n.originalId !== undefined) z.originalId = n.originalId;
        if (n.lanacId !== undefined) z.lanacId = n.lanacId;
        if (n.razlogStorna !== undefined) z.razlogStorna = n.razlogStorna;
        if (n.referenca !== undefined) z.referenca = n.referenca;
        if (n.refundiraneStavke !== undefined) z.refundiraneStavke = n.refundiraneStavke;
        if (n.potpisKupca) z.potpisKupca = true;
        await this.o.skladiste.sacuvaj(z);
        await this.o.skladiste.dodajTok({ zapisId: id, vreme: sad, dogadjaj: 'primljen', uStanje: 'RECEIVED' });
      }
      return this.pripremiIPosalji(z, zahtev, n);
    });
  }

  private async pripremiIPosalji(z: ZapisRacuna, zahtev: ZahtevZaRacun, n: Nacrt): Promise<ZapisRacuna> {
    const p = await this.o.podesavanje();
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
      pripremljen,
      ukupno: pripremljen.ukupno,
      vrsta: pripremljen.vrsta,
    });
    return this.posalji(z, mesto, prov);
  }

  protected provajder(mesto: FiskalnoMesto): FiscalProvider | undefined {
    return mesto.sistem === 'emost' ? this.o.emost : this.o.minimax;
  }

  /** Jedno slanje PFR-u sa RequestId-em zapisa; stanje po klasi ishoda. */
  private async posalji(z: ZapisRacuna, mesto: FiskalnoMesto, prov: FiscalProvider): Promise<ZapisRacuna> {
    if (!z.pripremljen || !z.zahtev) throw new FiskalnaGreska('NEDOZVOLJEN_PRELAZ', `Zapis ${z.id} nema pripremljen račun.`);
    const pripremljen = z.pripremljen;
    z = await this.upisi(prelaz(z, 'SUBMITTING', this.o.sat.sad(), 'slanje', { pokusaji: z.pokusaji + 1 }));

    let ishod: IshodPoziva;
    try {
      ishod = await prov.izdaj(mesto, pripremljen, z.requestId, z.zahtev as ZahtevZaRacun);
    } catch (e) {
      // Konektor ne bi trebalo da baca; ako baci, ne znamo da li je stiglo → najbezbednije.
      ishod = jeFiskalnaGreska(e)
        ? { klasa: 'ODBIJEN', poruka: e.message }
        : { klasa: 'ISHOD_NEPOZNAT', poruka: e instanceof Error ? e.message : 'nepoznata greška' };
    }
    const sad = this.o.sat.sad();

    switch (ishod.klasa) {
      case 'IZDAT':
        return this.izdato(z, ishod.rezultat, 'izdat');
      case 'ODBIJEN': {
        const greske = ishod.greske?.map((g) => `${g.polje}: ${g.kod}`).join('; ');
        const detalj = greske ? `${ishod.poruka} (${greske})` : ishod.poruka;
        const r = await this.upisi(prelaz(z, 'REJECTED', sad, 'odbijen', { razlozi: dodajRazlog(z.razlozi, { kod: 'odbijen', detalj }) }, detalj));
        await this.objaviGresku(r);
        return r;
      }
      case 'SERTIFIKAT': {
        // TODO(e-most): posle zamene sertifikata ponovno izdavanje ide novim ključem.
        const detalj = `PFR nije prihvatio sertifikat ili PAK: ${ishod.poruka}`;
        const r = await this.upisi(prelaz(z, 'REJECTED', sad, 'sertifikat', { razlozi: dodajRazlog(z.razlozi, { kod: 'sertifikat_odbijen', detalj }) }, detalj));
        await this.objaviGresku(r);
        return r;
      }
      case 'NIJE_POSLATO':
      case 'PRIVREMENO': {
        const sledeci = new Date(sad.getTime() + this.odlaganje(z.pokusaji));
        return this.upisi(prelaz(z, 'NOT_FISCALIZED', sad, 'nije_fiskalizovan', { sledeciPokusaj: sledeci }, ishod.poruka));
      }
      case 'ISHOD_NEPOZNAT': {
        // Nikad ponovo naslepo: samo provera kod PU (proveriKodPU) odlučuje.
        const u = await this.upisi(prelaz(z, 'OUTCOME_UNKNOWN', sad, 'ishod_nepoznat', {}, ishod.poruka));
        const r = await this.upisi(
          prelaz(u, 'RECONCILING', sad, 'za_proveru', {
            razlozi: dodajRazlog(u.razlozi, { kod: 'ishod_nepoznat', detalj: 'Ne zna se da li je PFR izdao račun; proveriti kod PU.' }),
          }),
        );
        await this.objaviGresku(r);
        return r;
      }
    }
  }

  /** Posle PFR broja: provera do pare, osnovica iz našeg računa, događaj. */
  private async izdato(z: ZapisRacuna, rez: RezultatPFR, dogadjaj: string): Promise<ZapisRacuna> {
    const nasi = new Map((z.pripremljen?.porezi ?? []).map((p) => [p.oznaka, p.osnovica]));
    const rezultat: RezultatPFR = { ...rez, porezi: rez.porezi.map((p) => ({ ...p, osnovica: nasi.get(p.oznaka) ?? p.osnovica })) };
    let razlozi = z.razlozi.filter((r) => r.kod !== 'ishod_nepoznat');
    if (z.ukupno !== undefined) {
      const raz = proveriDoPare(rezultat.ukupno, z.ukupno, 'Iznos iz PFR-a');
      if (raz) razlozi = dodajRazlog(razlozi, raz);
    }
    const r = await this.upisi(prelaz(z, 'FISCALIZED', this.o.sat.sad(), dogadjaj, { rezultat, razlozi }, rezultat.pfrBroj));
    await this.objaviIzdat(r);
    return r;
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

  // TODO(e-most): `sacuvaj` i `objavi` u istoj transakciji baze (pravi outbox).
  private async objaviIzdat(z: ZapisRacuna): Promise<void> {
    // Kopija nije nov promet: ne sme da pokrene ni zalihe ni povraćaj novca.
    if (z.vrsta === 'Copy') return;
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
    if (z.lokacija !== undefined) d.lokacija = z.lokacija;
    await this.o.outbox.objavi(d);
  }

  /**
   * Za zapis sa nepoznatim ishodom pita PFR po RequestId-u.
   * Nađen → izdat; sigurno ne postoji → NOT_FISCALIZED (tek tada novo slanje, istim RequestId-em); nejasno → ostaje.
   */
  async proveriKodPU(kljuc: string): Promise<ZapisRacuna> {
    const z0 = await this.o.skladiste.poKljucu(kljuc);
    if (!z0) throw new FiskalnaGreska('NEPOZNAT_RACUN', 'Nema zapisa za ovaj ključ.', { kljuc });
    return this.poslovi.pokreni(kljuc, z0.hesTela, async () => {
      let z = (await this.o.skladiste.procitaj(z0.id)) ?? z0;
      const sad = this.o.sat.sad();
      if (z.stanje === 'OUTCOME_UNKNOWN') z = await this.upisi(prelaz(z, 'RECONCILING', sad, 'za_proveru'));
      if (z.stanje !== 'RECONCILING') return z;
      const { mesto, prov } = await this.mestoZapisa(z);
      const ishod = await prov.proveri(mesto, z.requestId);
      switch (ishod.klasa) {
        case 'NADJEN':
          return this.izdato(z, ishod.rezultat, 'nadjen_kod_pu');
        case 'NE_POSTOJI':
          return this.upisi(
            prelaz(z, 'NOT_FISCALIZED', sad, 'ne_postoji_kod_pu', {
              razlozi: z.razlozi.filter((r) => r.kod !== 'ishod_nepoznat'),
              sledeciPokusaj: sad,
            }),
          );
        case 'NEJASNO':
          await this.o.skladiste.dodajTok({ zapisId: z.id, vreme: sad, dogadjaj: 'provera_nejasna', detalj: ishod.poruka });
          return z;
      }
    });
  }

  private async mestoZapisa(z: ZapisRacuna): Promise<{ mesto: FiskalnoMesto; prov: FiscalProvider }> {
    const p = await this.o.podesavanje();
    const mesto = p.mesta.find((m) => m.id === z.fiskalnoMestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${z.fiskalnoMestoId ?? '?'} ne postoji.`);
    const prov = this.provajder(mesto);
    if (!prov) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Za mesto ${mesto.id} nema provajdera.`);
    return { mesto, prov };
  }

  /** Ponavlja samo NOT_FISCALIZED kojima je došlo vreme (isti RequestId, isti račun). */
  async obradiNaCekanju(): Promise<IshodObrade> {
    const sad = this.o.sat.sad();
    const cekaju = (await this.o.skladiste.uStanju(['NOT_FISCALIZED'])).filter(
      (z) => !z.sledeciPokusaj || z.sledeciPokusaj.getTime() <= sad.getTime(),
    );
    let izdato = 0;
    for (const z0 of cekaju) {
      const r = await this.poslovi.pokreni(z0.kljuc, z0.hesTela, async () => {
        const z = await this.o.skladiste.procitaj(z0.id);
        if (!z || z.stanje !== 'NOT_FISCALIZED') return z;
        const { mesto, prov } = await this.mestoZapisa(z);
        return this.posalji(z, mesto, prov);
      });
      if (r?.stanje === 'FISCALIZED') izdato++;
    }
    const jos = (await this.o.skladiste.uStanju(['NOT_FISCALIZED'])).length;
    return { pokusano: cekaju.length, izdato, jos };
  }

  /** Veza sa PFR-om za mesto: status, stope (keš se osvežava), „važi do“ sertifikata. */
  async proveriVezu(mestoId: string): Promise<StanjeVeze> {
    const p = await this.o.podesavanje();
    const mesto = p.mesta.find((m) => m.id === mestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${mestoId} ne postoji.`);
    const prov = this.provajder(mesto);
    if (!prov) return { ok: false, greska: 'Izdavanje kroz Minimax nije povezano.' };
    return prov.proveriVezu(mesto);
  }

  /** Originalni račun po PFR broju; refundacija/kopija/storno samo nad našim izdatim računom. */
  protected async original(pfrBroj: string, dozvoljeneVrste: VrstaRacuna[]): Promise<ZapisRacuna & { pripremljen: PripremljenRacun; rezultat: RezultatPFR }> {
    const o = await this.o.skladiste.poPfrBroju(pfrBroj);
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
    const refundacija = await this.brava.uRedu(`original:${original.id}`, async () => {
      const ranije = (await this.o.skladiste.poOriginalu(original.id)).filter(
        (z) => z.transakcija === 'Refund' && z.vrsta !== 'Copy' && z.stanje !== 'REJECTED' && z.kljuc !== kljuc,
      );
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
      return this.obradi(zahtevIzRacuna(kljuc, original, racun, this.o.sat.sad()), this.nacrtIzvedenog(original, racun, { refundiraneStavke: stavke }), {
        radnja: 'refundacija',
        pfrBroj,
        ...ostalo,
      });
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
    const p = await this.o.podesavanje();
    const mesto = p.mesta.find((m) => m.id === original.fiskalnoMestoId);
    if (!mesto) throw new FiskalnaGreska('NEPOZNATO_MESTO', `Fiskalno mesto ${original.fiskalnoMestoId ?? '?'} ne postoji.`);
    return this.brava.uRedu(`original:${original.id}`, async () => {
      const ranije = (await this.o.skladiste.poOriginalu(original.id)).filter(
        (z) => z.transakcija === 'Refund' && z.vrsta !== 'Copy' && z.stanje !== 'REJECTED' && z.kljuc !== o.kljuc,
      );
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
      );
    });
  }

  private nacrtIzvedenog(original: ZapisRacuna, racun: PripremljenRacun, dodatak: Partial<Nacrt>): Nacrt {
    const n: Nacrt = { vrsta: racun.vrsta, transakcija: racun.transakcija, pripremljen: racun, originalId: original.id, ...dodatak };
    if (racun.referenca) n.referenca = racun.referenca;
    if (original.fiskalnoMestoId !== undefined) n.mestoId = original.fiskalnoMestoId;
    if (original.stampa !== undefined) n.stampa = original.stampa;
    if (original.lanacId !== undefined) n.lanacId = original.lanacId;
    return n;
  }

  /** Zapis i dnevnik (za ekran detalja). */
  async zapis(kljuc: string): Promise<ZapisRacuna | undefined> {
    return this.o.skladiste.poKljucu(kljuc);
  }
}
