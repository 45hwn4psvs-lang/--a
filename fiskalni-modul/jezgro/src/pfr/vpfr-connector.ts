import type { EmostMesto } from '../domen/fiskalno-mesto.js';
import type { HttpOdgovor, HttpPort, HttpZahtev } from '../portovi/http.js';
import type { Logger } from '../portovi/log.js';
import type { SecretStore } from '../portovi/tajne.js';
import type { PripremljenRacun } from '../racun/sastavljanje.js';
import { klasifikujGresku, klasifikujOdgovor } from './klasifikacija.js';
import type { IshodPoziva, IshodProvere, PfrConnector, StatusPFR } from './pfr-connector.js';
import { greskeValidacije, JEZIK_ZURNALA, PUTANJE, rezultatIzOdgovora, statusIzOdgovora, teloRacuna, ZAGLAVLJA } from './taxcore-polja.js';

export interface VpfrOpcije {
  mesto: EmostMesto;
  http: HttpPort;
  tajne: SecretStore;
  log: Logger;
  sad: () => Date;
  timeoutMs?: number;
}

function parsiraj(o: HttpOdgovor): unknown {
  try {
    return o.telo ? JSON.parse(o.telo) : {};
  } catch {
    return undefined;
  }
}

/** V-PFR: HTTPS sa mTLS sertifikatom iz fajla (.p12/.pfx) + lozinka + PAK. */
export class VpfrConnector implements PfrConnector {
  readonly vrsta = 'v-pfr' as const;
  private readonly o: VpfrOpcije;

  constructor(opcije: VpfrOpcije) {
    this.o = opcije;
  }

  private async zahtev(metod: HttpZahtev['metod'], putanja: string, dodatna: Record<string, string>, telo?: unknown): Promise<HttpOdgovor> {
    const t = await this.o.tajne.procitaj(this.o.mesto.sertifikatRef);
    const z: HttpZahtev = {
      metod,
      url: this.o.mesto.vpfrUrl.replace(/\/$/, '') + putanja,
      zaglavlja: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        [ZAGLAVLJA.jezik]: JEZIK_ZURNALA,
        [ZAGLAVLJA.pak]: t.pak,
        ...dodatna,
      },
      tls: { pfx: t.pfx, lozinka: t.lozinka },
      timeoutMs: this.o.timeoutMs ?? 15000,
    };
    if (telo !== undefined) z.telo = JSON.stringify(telo);
    this.o.log.info('pfr.poziv', { mesto: this.o.mesto.id, metod, putanja });
    return this.o.http.posalji(z);
  }

  async status(): Promise<StatusPFR> {
    const o = await this.zahtev('GET', PUTANJE.status, {});
    if (o.status !== 200) throw new Error(`PFR status: HTTP ${o.status}`);
    return statusIzOdgovora(parsiraj(o), this.o.sad());
  }

  async attention(): Promise<boolean> {
    const o = await this.zahtev('GET', PUTANJE.attention, {});
    return o.status === 200;
  }

  async pin(_pin: string): Promise<string> {
    // V-PFR nema PIN (bezbednosni element je u fajlu).
    return '0100';
  }

  async createInvoice(racun: PripremljenRacun, requestId: string): Promise<IshodPoziva> {
    let o: HttpOdgovor;
    try {
      o = await this.zahtev('POST', PUTANJE.izdaj, { [ZAGLAVLJA.requestId]: requestId }, teloRacuna(racun));
    } catch (e) {
      const klasa = klasifikujGresku(e);
      this.o.log.warn('pfr.greska', { mesto: this.o.mesto.id, requestId, klasa });
      return { klasa: klasa === 'IZDAT' ? 'ISHOD_NEPOZNAT' : klasa, poruka: e instanceof Error ? e.message : 'greška transporta' };
    }
    const klasa = klasifikujOdgovor(o);
    this.o.log.info('pfr.odgovor', { mesto: this.o.mesto.id, requestId, status: o.status, klasa });
    const json = parsiraj(o);
    if (klasa === 'IZDAT') {
      try {
        return { klasa, rezultat: rezultatIzOdgovora(json) };
      } catch (e) {
        // Potpisan ali nečitljiv odgovor: ne znamo šta je PFR upisao.
        return { klasa: 'ISHOD_NEPOZNAT', poruka: e instanceof Error ? e.message : 'neispravan odgovor', httpStatus: o.status };
      }
    }
    if (klasa === 'ODBIJEN') {
      return { klasa, poruka: `PFR je odbio račun (HTTP ${o.status}).`, httpStatus: o.status, greske: greskeValidacije(json) };
    }
    return { klasa, poruka: `HTTP ${o.status}`, httpStatus: o.status };
  }

  async getInvoice(requestId: string): Promise<IshodProvere> {
    let o: HttpOdgovor;
    try {
      o = await this.zahtev('GET', PUTANJE.proveri(requestId), { [ZAGLAVLJA.requestId]: requestId });
    } catch (e) {
      return { klasa: 'NEJASNO', poruka: e instanceof Error ? e.message : 'greška transporta' };
    }
    // Sandbox 2026-12-25: nepoznat RequestId → 200 sa telom tačno `null` (Content-Length 4). Samo to je NE_POSTOJI.
    if (o.status === 200 && o.telo.trim() === 'null') return { klasa: 'NE_POSTOJI' };
    if (o.status === 200) {
      try {
        return { klasa: 'NADJEN', rezultat: rezultatIzOdgovora(parsiraj(o)) };
      } catch (e) {
        return { klasa: 'NEJASNO', poruka: e instanceof Error ? e.message : 'neispravan odgovor' };
      }
    }
    // 404 nije viđen na sandbox-u; zadržan kao ne postoji. Prazno telo ostaje NEJASNO (moguć prekid prenosa).
    if (o.status === 404) return { klasa: 'NE_POSTOJI' };
    return { klasa: 'NEJASNO', poruka: `HTTP ${o.status}` };
  }
}
