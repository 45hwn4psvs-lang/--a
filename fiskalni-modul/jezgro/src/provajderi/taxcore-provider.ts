import { createHash } from 'node:crypto';
import { FiskalnaGreska } from '../domen/greske.js';
import type { IdentitetPfr } from '../domen/zapis.js';
import type { EmostMesto, FiskalnoMesto } from '../domen/fiskalno-mesto.js';
import type { PoreskeStope } from '../domen/tipovi.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import { LpfrConnector } from '../pfr/lpfr-connector.js';
import type { IshodPoziva, IshodProvere, PfrConnector } from '../pfr/pfr-connector.js';
import { VpfrConnector } from '../pfr/vpfr-connector.js';
import type { CertificateReader } from '../portovi/sertifikat.js';
import type { HttpPort } from '../portovi/http.js';
import type { Logger } from '../portovi/log.js';
import type { Clock } from '../portovi/sat.js';
import type { Skladiste } from '../portovi/skladiste.js';
import type { SecretStore } from '../portovi/tajne.js';
import { sastaviRacun, type OpcijeSastavljanja, type PripremljenRacun, type Tabele } from '../racun/sastavljanje.js';
import type { FiscalProvider, RezultatPripreme, StanjeVeze } from './fiscal-provider.js';

export interface TaxCoreOpcije {
  skladiste: Skladiste;
  http: HttpPort;
  tajne: SecretStore;
  log: Logger;
  sat: Clock;
  sertifikati?: CertificateReader;
  /** Koliko dugo važi keš poreskih stopa pre novog `status` poziva. TODO(e-most): podesiti. */
  kesStopaMs?: number;
  /** Za testove/L-PFR: zamena izbora konektora. */
  konektor?: (mesto: EmostMesto) => PfrConnector;
}

const DAN_MS = 24 * 60 * 60 * 1000;

function samoEmost(mesto: FiskalnoMesto): EmostMesto {
  if (mesto.sistem !== 'emost') throw new FiskalnaGreska('NEPOZNATO_MESTO', `Mesto ${mesto.id} ne izdaje kroz e-most.`);
  return mesto;
}

/** e-most kao izdavalac: sastavljanje (korak 5) + PFR konektor izabran po `mesto.pfr`. */
export class TaxCoreProvider implements FiscalProvider {
  readonly sistem = 'emost' as const;
  private readonly o: TaxCoreOpcije;
  private readonly konektori = new Map<string, PfrConnector>();

  constructor(o: TaxCoreOpcije) {
    this.o = o;
  }

  private konektor(mesto: EmostMesto): PfrConnector {
    // Adresa i sertifikat su u ključu: posle izmene mesta ne sme da ostane konektor sa starim.
    const kljuc = JSON.stringify([mesto.organizationId ?? '', mesto.id, mesto.vpfrUrl, mesto.sertifikatRef, mesto.jid ?? '']);
    const postojeci = this.konektori.get(kljuc);
    if (postojeci) return postojeci;
    const k = this.o.konektor
      ? this.o.konektor(mesto)
      : mesto.pfr === 'l-pfr'
        ? new LpfrConnector()
        : new VpfrConnector({ mesto, http: this.o.http, tajne: this.o.tajne, log: this.o.log, sad: () => this.o.sat.sad() });
    this.konektori.set(kljuc, k);
    return k;
  }

  /** Stope iz keša; ako ih nema ili su stare, pita PFR (`status`). */
  async stope(mesto: EmostMesto, osvezi = false): Promise<PoreskeStope> {
    const kes = await this.o.skladiste.stope(mesto.id);
    const granica = this.o.kesStopaMs ?? DAN_MS;
    if (!osvezi && kes && this.o.sat.sad().getTime() - kes.preuzeto.getTime() < granica) return kes;
    try {
      const s = await this.konektor(mesto).status();
      await this.o.skladiste.sacuvajStope(mesto.id, s.stope);
      return s.stope;
    } catch (e) {
      // Bez veze: stare stope su bolje nego ništa (stopa po datumu se ionako bira po `vaziOd`).
      if (kes) {
        this.o.log.warn('stope iz keša, PFR status nije dostupan', { mesto: mesto.id });
        return kes;
      }
      throw e;
    }
  }

  async pripremi(zahtev: ZahtevZaRacun, mesto: FiskalnoMesto, tabele: Tabele, opcije: OpcijeSastavljanja): Promise<RezultatPripreme> {
    const m = samoEmost(mesto);
    return sastaviRacun(zahtev, m, await this.stope(m), tabele, opcije);
  }

  async izdaj(mesto: FiskalnoMesto, racun: PripremljenRacun, requestId: string): Promise<IshodPoziva> {
    return this.konektor(samoEmost(mesto)).createInvoice(racun, requestId);
  }

  async proveri(mesto: FiskalnoMesto, requestId: string): Promise<IshodProvere> {
    return this.konektor(samoEmost(mesto)).getInvoice(requestId);
  }

  async identitet(mesto: FiskalnoMesto): Promise<IdentitetPfr> {
    const m = samoEmost(mesto);
    const i: IdentitetPfr = { url: m.vpfrUrl.replace(/\/$/, ''), sertifikatRef: m.sertifikatRef };
    if (m.jid) i.uid = m.jid;
    try {
      const t = await this.o.tajne.procitaj(m.sertifikatRef);
      i.sertifikat = createHash('sha256').update(t.pfx).digest('hex');
    } catch {
      // Bez tajni ionako nema slanja.
    }
    return i;
  }

  async zaIdentitet(mesto: FiskalnoMesto, identitet: IdentitetPfr): Promise<FiskalnoMesto | undefined> {
    const m = samoEmost(mesto);
    const stari: EmostMesto = { ...m, vpfrUrl: identitet.url, sertifikatRef: identitet.sertifikatRef ?? m.sertifikatRef };
    if (identitet.uid !== undefined) stari.jid = identitet.uid;
    if (identitet.sertifikat === undefined) return stari;
    // Stari sertifikat je upotrebljiv samo ako pod referencom i dalje stoji isti fajl.
    return (await this.identitet(stari)).sertifikat === identitet.sertifikat ? stari : undefined;
  }

  async proveriVezu(mesto: FiskalnoMesto): Promise<StanjeVeze> {
    const m = samoEmost(mesto);
    const v: StanjeVeze = { ok: false };
    let vaziDo = m.sertifikatVaziDo;
    if (this.o.sertifikati) {
      try {
        const t = await this.o.tajne.procitaj(m.sertifikatRef);
        vaziDo = (await this.o.sertifikati.procitaj(t.pfx, t.lozinka)).vaziDo;
      } catch {
        v.greska = 'Sertifikat nije moguće pročitati.';
      }
    }
    if (vaziDo) v.sertifikatVaziDo = vaziDo;
    try {
      const k = this.konektor(m);
      const s = await k.status();
      await this.o.skladiste.sacuvajStope(m.id, s.stope);
      v.stope = s.stope;
      if (s.vremePFR) v.vremePFR = s.vremePFR;
      if (k.vrsta === 'l-pfr') v.attention = await k.attention();
      v.ok = v.greska === undefined && v.attention !== false;
    } catch (e) {
      v.greska = e instanceof Error ? e.message : 'PFR ne odgovara.';
    }
    return v;
  }
}
