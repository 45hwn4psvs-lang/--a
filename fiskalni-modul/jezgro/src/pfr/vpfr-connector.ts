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
  esirBroj?: string;
}

/** V-PFR potpisuje sporo pod opterećenjem; prekratak rok pravi nepoznate ishode. TODO(sandbox): izmeriti (PU-16). */
const ROK_SLANJA_MS = 90_000;
const ROK_CITANJA_MS = 30_000;

/** Zaglavlje Retry-After: sekunde ili HTTP datum. */
function retryAfterMs(o: HttpOdgovor, sad: Date): number | undefined {
  const v = Object.entries(o.zaglavlja).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
  if (v === undefined) return undefined;
  const ms = /^\d+$/.test(v.trim()) ? Number(v) * 1000 : Date.parse(v) - sad.getTime();
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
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

  /** Sve pre mreže: ako ovde nešto pukne, zahtev sigurno nije poslat. */
  private async sastavi(metod: HttpZahtev['metod'], putanja: string, dodatna: Record<string, string>, telo?: unknown): Promise<HttpZahtev> {
    const t = await this.o.tajne.procitaj(this.o.mesto.sertifikatRef);
    if (t.organizationId !== undefined && this.o.mesto.organizationId !== undefined && t.organizationId !== this.o.mesto.organizationId) {
      throw new Error('Tajna ne pripada organizaciji fiskalnog mesta.');
    }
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
      timeoutMs: this.o.timeoutMs ?? (metod === 'POST' ? ROK_SLANJA_MS : ROK_CITANJA_MS),
    };
    if (telo !== undefined) z.telo = JSON.stringify(telo);
    this.o.log.info('pfr.poziv', { mesto: this.o.mesto.id, metod, putanja });
    return z;
  }

  private async zahtev(metod: HttpZahtev['metod'], putanja: string, dodatna: Record<string, string>): Promise<HttpOdgovor> {
    return this.o.http.posalji(await this.sastavi(metod, putanja, dodatna));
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
    let z: HttpZahtev;
    try {
      z = await this.sastavi('POST', PUTANJE.izdaj, { [ZAGLAVLJA.requestId]: requestId }, teloRacuna(racun, this.o.esirBroj));
    } catch (e) {
      this.o.log.warn('pfr.greska', { mesto: this.o.mesto.id, requestId, klasa: 'NIJE_POSLATO' });
      return { klasa: 'NIJE_POSLATO', poruka: e instanceof Error ? e.message : 'zahtev nije sastavljen' };
    }
    let o: HttpOdgovor;
    try {
      o = await this.o.http.posalji(z);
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
    const cekaj = klasa === 'PRIVREMENO' ? retryAfterMs(o, this.o.sad()) : undefined;
    return { klasa, poruka: `HTTP ${o.status}`, httpStatus: o.status, ...(cekaj !== undefined ? { retryAfterMs: cekaj } : {}) };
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
    // 404 je češće pogrešna ruta ili proxy nego „nema računa“; kao i prazno telo, ostaje NEJASNO.
    return { klasa: 'NEJASNO', poruka: `HTTP ${o.status}`, ...(o.status === 401 || o.status === 403 ? { odbijen: true } : {}) };
  }
}
