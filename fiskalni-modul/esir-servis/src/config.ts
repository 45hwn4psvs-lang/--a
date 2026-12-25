import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { ResenjePU } from '@e-most/fiskalno-jezgro';

const CELO = (def: number) => z.coerce.number().int().positive().default(def);

const sema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: CELO(3000),
  HOST: z.string().default('0.0.0.0'),
  ESIR_DB_POOL_MAX: CELO(20),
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
  secretsFile: string | undefined;
  extraCaFiles: string[];
  pfrTimeoutMs: number;
  workerIntervalMs: number;
  reconcileQuietMs: number;
  idempotencyWaitMs: number;
  idempotencyStaleMs: number;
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
    secretsFile: e.ESIR_SANDBOX_ENV,
    extraCaFiles: (e.ESIR_EXTRA_CA_FILES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    pfrTimeoutMs: e.ESIR_PFR_TIMEOUT_MS,
    workerIntervalMs: e.ESIR_WORKER_INTERVAL_MS,
    reconcileQuietMs: e.ESIR_RECONCILE_QUIET_MS,
    idempotencyWaitMs: e.ESIR_IDEMPOTENCY_WAIT_MS,
    idempotencyStaleMs: e.ESIR_IDEMPOTENCY_STALE_MS,
    resenjePU:
      delova === 3
        ? { broj: e.ESIR_RESENJE_PU_BROJ as string, ibEsir: e.ESIR_RESENJE_PU_IB as string, verzija: e.ESIR_RESENJE_PU_VERZIJA as string }
        : undefined,
    serviceVersion,
  };
}
