import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { ResenjePU } from '@e-most/fiskalno-jezgro';
import type { PodesavanjeOutboxa } from './worker/outbox-dispatcher.js';
import type { PodesavanjeWorkera } from './worker/uporedo.js';

const CELO = (def: number) => z.coerce.number().int().positive().default(def);

const sema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: CELO(3000),
  HOST: z.string().default('0.0.0.0'),
  ESIR_DB_POOL_MAX: CELO(20),
  /** Najviše istovremenih API zahteva jedne organizacije po procesu; preko toga `429`. */
  ESIR_ORG_MAX_INFLIGHT: CELO(64),
  /** Worker: koliko organizacija se obrađuje istovremeno; poslovi ka PFR-u ukupno, po organizaciji i po adresi PFR-a. */
  ESIR_WORKER_ORGS: CELO(16),
  ESIR_WORKER_CONCURRENCY: CELO(32),
  ESIR_WORKER_PER_ORG: CELO(8),
  ESIR_WORKER_PER_PFR_HOST: CELO(8),
  /**
   * Putanja do fajla sa tajnama (npr. /root/.esir-sandbox/sandbox.env). Sadržaj se nikad ne učitava u env.
   * Zaseban sertifikat po ESIR-u: isti ne sme da koristi nijedan drugi sistem (provera niza `totalCounter`).
   */
  ESIR_SANDBOX_ENV: z.string().min(1).optional(),
  /** Dodatni korenski sertifikati (PEM ili DER), odvojeni zarezom. */
  ESIR_EXTRA_CA_FILES: z.string().optional(),
  /** V-PFR potpisuje sporo pod opterećenjem; prekratak rok pravi nepoznate ishode. */
  ESIR_PFR_TIMEOUT_MS: CELO(90_000),
  ESIR_WORKER_INTERVAL_MS: CELO(5_000),
  /** Period mirovanja posle nepoznatog ishoda pre provere kod PU (ADR (d); UNVERIFIED, meri se na sandbox-u). */
  // Kraće mirovanje bi moglo da proglasi „ne postoji“ dok PFR još potpisuje.
  ESIR_RECONCILE_QUIET_MS: CELO(120_000).pipe(z.number().min(120_000)),
  ESIR_IDEMPOTENCY_WAIT_MS: CELO(15_000),
  /** Isporuka outbox-a: istovremeno u procesu, po adresi, veličina preuzimanja, rezervni obilazak i zakup. */
  ESIR_OUTBOX_CONCURRENCY: CELO(32),
  ESIR_OUTBOX_PER_ENDPOINT: CELO(8),
  ESIR_OUTBOX_BATCH: CELO(100),
  ESIR_OUTBOX_POLL_MS: CELO(1_000),
  ESIR_OUTBOX_LEASE_MS: CELO(60_000),
  ESIR_OUTBOX_BREAKER_FAILURES: CELO(5),
  ESIR_WEBHOOK_TIMEOUT_MS: CELO(10_000),
  /** Fajl sa `ESIR_WEBHOOK_<REF>_SECRET`; podrazumevano isti kao ESIR_SANDBOX_ENV. */
  ESIR_WEBHOOK_SECRETS: z.string().min(1).optional(),
  /** `1`: dozvoljene su i http adrese (samo lokalni razvoj i merenja). */
  ESIR_WEBHOOK_ALLOW_HTTP: z.enum(['0', '1']).optional(),
  ESIR_IDEMPOTENCY_STALE_MS: CELO(120_000),
  /** Rešenje PU o odobrenju ESIR-a; dok ga nema, produkcijska prodajna mesta su zaključana (ADR (b)). */
  ESIR_RESENJE_PU_BROJ: z.string().optional(),
  ESIR_RESENJE_PU_IB: z.string().optional(),
  ESIR_RESENJE_PU_VERZIJA: z.string().optional(),
  /** ESIR broj na računu (R-056) = IB rešenja o odobrenju + „/“ + verzija softvera. Oba ili nijedno. */
  ESIR_IB: z.string().regex(/^[^\s/]+$/).optional(),
  ESIR_VERZIJA: z.string().regex(/^[^\s/]+$/).optional(),
  /** `1`: ESIR_VERZIJA se namerno razlikuje od verzije paketa (npr. rešenje PU navodi drugu oznaku). */
  ESIR_VERZIJA_IZRICITA: z.enum(['0', '1']).optional(),
});

export interface Config {
  databaseUrl: string;
  port: number;
  host: string;
  poolMax: number;
  orgMaxInFlight: number;
  worker: PodesavanjeWorkera;
  secretsFile: string | undefined;
  extraCaFiles: string[];
  pfrTimeoutMs: number;
  workerIntervalMs: number;
  reconcileQuietMs: number;
  idempotencyWaitMs: number;
  idempotencyStaleMs: number;
  outbox: PodesavanjeOutboxa;
  webhookSecretsFile: string | undefined;
  webhookAllowHttp: boolean;
  resenjePU: ResenjePU | undefined;
  /** Bez njega live_ ključ ne izdaje, a test_ izdaje uz oznaku `esir_number_missing`. */
  esirBroj: string | undefined;
  serviceVersion: string;
}

function verzijaPaketa(): string {
  try {
    const p = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return p.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Čita podešavanje iz env. Nepotpuno rešenje PU (samo deo polja) je greška, ne tiho "bez rešenja". */
export function ucitajConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = sema.safeParse(env);
  if (!r.success) {
    const polja = r.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Neispravno podešavanje (env): ${polja}`);
  }
  const e = r.data;
  const delova = [e.ESIR_RESENJE_PU_BROJ, e.ESIR_RESENJE_PU_IB, e.ESIR_RESENJE_PU_VERZIJA].filter(Boolean).length;
  if (delova !== 0 && delova !== 3) throw new Error('Rešenje PU traži sva tri polja: ESIR_RESENJE_PU_BROJ, _IB i _VERZIJA.');
  if (Boolean(e.ESIR_IB) !== Boolean(e.ESIR_VERZIJA)) throw new Error('ESIR broj traži oba polja: ESIR_IB i ESIR_VERZIJA.');
  const serviceVersion = verzijaPaketa();
  if (e.ESIR_VERZIJA && e.ESIR_VERZIJA !== serviceVersion && e.ESIR_VERZIJA_IZRICITA !== '1') {
    throw new Error(`ESIR_VERZIJA (${e.ESIR_VERZIJA}) nije verzija ovog softvera (${serviceVersion}); ako je namerno, postavite ESIR_VERZIJA_IZRICITA=1.`);
  }
  // Zakup mora da nadživi isporuku koja je upravo počela, inače bi je drugi worker ponovio.
  if (e.ESIR_OUTBOX_LEASE_MS < 2 * e.ESIR_WEBHOOK_TIMEOUT_MS) throw new Error('ESIR_OUTBOX_LEASE_MS mora biti bar dvostruki ESIR_WEBHOOK_TIMEOUT_MS.');
  const esirBroj = e.ESIR_IB ? `${e.ESIR_IB}/${e.ESIR_VERZIJA}` : undefined;
  if (esirBroj && esirBroj.length > 60) throw new Error('ESIR broj (ESIR_IB/ESIR_VERZIJA) ima najviše 60 znakova.');
  if (esirBroj && delova === 3 && (e.ESIR_IB !== e.ESIR_RESENJE_PU_IB || e.ESIR_VERZIJA !== e.ESIR_RESENJE_PU_VERZIJA)) {
    throw new Error('ESIR_IB i ESIR_VERZIJA se razlikuju od rešenja PU (ESIR_RESENJE_PU_IB, _VERZIJA).');
  }
  return {
    esirBroj,
    databaseUrl: e.DATABASE_URL,
    port: e.PORT,
    host: e.HOST,
    poolMax: e.ESIR_DB_POOL_MAX,
    orgMaxInFlight: e.ESIR_ORG_MAX_INFLIGHT,
    worker: { organizacija: e.ESIR_WORKER_ORGS, ukupno: e.ESIR_WORKER_CONCURRENCY, poOrganizaciji: e.ESIR_WORKER_PER_ORG, poAdresi: e.ESIR_WORKER_PER_PFR_HOST },
    secretsFile: e.ESIR_SANDBOX_ENV,
    extraCaFiles: (e.ESIR_EXTRA_CA_FILES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    pfrTimeoutMs: e.ESIR_PFR_TIMEOUT_MS,
    workerIntervalMs: e.ESIR_WORKER_INTERVAL_MS,
    reconcileQuietMs: e.ESIR_RECONCILE_QUIET_MS,
    idempotencyWaitMs: e.ESIR_IDEMPOTENCY_WAIT_MS,
    idempotencyStaleMs: e.ESIR_IDEMPOTENCY_STALE_MS,
    outbox: {
      konkurentnost: e.ESIR_OUTBOX_CONCURRENCY,
      poAdresi: e.ESIR_OUTBOX_PER_ENDPOINT,
      grupa: e.ESIR_OUTBOX_BATCH,
      pollMs: e.ESIR_OUTBOX_POLL_MS,
      zakupMs: e.ESIR_OUTBOX_LEASE_MS,
      rokIsporukeMs: e.ESIR_WEBHOOK_TIMEOUT_MS,
      pragPrekidaca: e.ESIR_OUTBOX_BREAKER_FAILURES,
    },
    webhookSecretsFile: e.ESIR_WEBHOOK_SECRETS ?? e.ESIR_SANDBOX_ENV,
    webhookAllowHttp: e.ESIR_WEBHOOK_ALLOW_HTTP === '1',
    resenjePU:
      delova === 3
        ? { broj: e.ESIR_RESENJE_PU_BROJ as string, ibEsir: e.ESIR_RESENJE_PU_IB as string, verzija: e.ESIR_RESENJE_PU_VERZIJA as string }
        : undefined,
    serviceVersion,
  };
}
