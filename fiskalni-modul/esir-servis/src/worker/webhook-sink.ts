import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import type { Clock } from '@e-most/fiskalno-jezgro';
import { dekodiraj } from '../ports/codec.js';
import { parsirajEnvFajl } from '../ports/file-secret-store.js';
import { zapamtiTajnu } from '../ports/redakcija.js';
import type { DogadjajZaIsporuku, OutboxSink } from './outbox-sink.js';
import { potpisiWebhook, ZAGLAVLJE_POTPISA } from './webhook-potpis.js';

/** Poruka je kratak kod (`HTTP 500`, `TIMEOUT`, `ECONNREFUSED`): ide u `last_error` i log, bez adrese i tajne. */
export class WebhookGreska extends Error {
  constructor(kod: string) {
    super(kod);
    this.name = 'WebhookGreska';
  }
}

export interface WebhookTajne {
  procitaj(ref: string): Promise<string>;
}

const KES_MS = 5_000;

/** Tajne potpisa iz fajla: `ESIR_WEBHOOK_<REF>_SECRET=...` (isto pravilo imenovanja kao za sertifikate). */
export class FileWebhookTajne implements WebhookTajne {
  private kes: { kad: number; env: Promise<Map<string, string>> } | undefined;

  constructor(private readonly fajl: string | undefined) {}

  async procitaj(ref: string): Promise<string> {
    if (!this.fajl) throw new WebhookGreska('TAJNA_NIJE_PODESENA');
    if (!this.kes || Date.now() - this.kes.kad > KES_MS) {
      this.kes = { kad: Date.now(), env: readFile(this.fajl, 'utf8').then(parsirajEnvFajl) };
    }
    let env: Map<string, string>;
    try {
      env = await this.kes.env;
    } catch {
      this.kes = undefined;
      throw new WebhookGreska('TAJNE_NEDOSTUPNE');
    }
    const v = env.get(`ESIR_WEBHOOK_${ref.toUpperCase().replace(/-/g, '_')}_SECRET`);
    if (!v) throw new WebhookGreska('TAJNA_NIJE_PODESENA');
    zapamtiTajnu(v);
    return v;
  }
}

export interface OpcijeWebhooka {
  tajne: WebhookTajne;
  sat: Clock;
  timeoutMs: number;
  /** Samo za lokalni razvoj i merenja; inače je dozvoljen isključivo https. */
  dozvoliHttp: boolean;
}

/**
 * Potpisan POST na adresu organizacije, preko trajnih (keep-alive) veza. Uspeh je samo 2xx; preusmerenja se ne prate.
 * Potpis se pravi pri svakom pokušaju (`webhook-potpis.ts`). Primalac duplikate prepoznaje po `id` u telu.
 */
export class WebhookSink implements OutboxSink {
  readonly zahtevaCilj = true;
  private readonly http = new http.Agent({ keepAlive: true });
  private readonly https = new https.Agent({ keepAlive: true });

  constructor(private readonly o: OpcijeWebhooka) {}

  async dostavi(d: DogadjajZaIsporuku): Promise<void> {
    if (!d.cilj) throw new WebhookGreska('BEZ_ADRESE');
    const url = new URL(d.cilj.url);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && this.o.dozvoliHttp)) throw new WebhookGreska('NEDOZVOLJEN_PROTOKOL');
    const tajna = await this.o.tajne.procitaj(d.cilj.tajnaRef);
    const telo = JSON.stringify({
      id: d.kljuc,
      type: d.vrsta,
      organization_id: d.organizationId,
      created_at: d.nastalo,
      data: dekodiraj(d.payload),
    });
    await this.posalji(url, telo, tajna, true);
  }

  private posalji(url: URL, telo: string, tajna: string, smeJosJednom: boolean): Promise<void> {
    return new Promise((uspeh, neuspeh) => {
      const bezbedno = url.protocol === 'https:';
      let status = 0;
      const zahtev = (bezbedno ? https : http).request(url, {
        method: 'POST',
        agent: bezbedno ? this.https : this.http,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(telo),
          [ZAGLAVLJE_POTPISA]: potpisiWebhook(tajna, telo, this.o.sat.sad()),
        },
      });
      // Ukupan rok, ne samo mirovanje veze: primalac koji kaplje odgovor ne sme da drži mesto.
      const rok = setTimeout(() => zahtev.destroy(new WebhookGreska('TIMEOUT')), this.o.timeoutMs);
      const gotovo = (greska?: Error): void => {
        clearTimeout(rok);
        if (status >= 200 && status < 300) uspeh();
        else neuspeh(greska ?? new WebhookGreska(`HTTP ${status}`));
      };
      zahtev.on('response', (r) => {
        status = r.statusCode ?? 0;
        r.on('error', () => undefined);
        r.on('close', () => gotovo());
        r.resume();
      });
      zahtev.on('error', (e: NodeJS.ErrnoException) => {
        if (status) return;
        clearTimeout(rok);
        // Primalac je zatvorio trajnu vezu baš kad smo je ponovo upotrebili: jednom, na novoj.
        if (smeJosJednom && zahtev.reusedSocket && (e.code === 'ECONNRESET' || e.code === 'EPIPE')) {
          this.posalji(url, telo, tajna, false).then(uspeh, neuspeh);
          return;
        }
        neuspeh(e instanceof WebhookGreska ? e : new WebhookGreska(e.code ?? 'MREZA'));
      });
      zahtev.end(telo);
    });
  }

  zatvori(): void {
    this.http.destroy();
    this.https.destroy();
  }
}
