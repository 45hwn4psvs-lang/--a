import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { pokreniMigracije } from '../../src/db/migrate.js';

export const PERF_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT_DIR = path.join(PERF_DIR, 'out');
export const RUN_DIR = process.env.PERF_RUN_DIR ?? '/var/tmp/esir-perf';
export const PG_PORT = Number(process.env.PERF_PG_PORT ?? 54339);
export const url = (uloga: 'esir_owner' | 'esir_app' | 'postgres', db: string): string => `postgresql://${uloga}@127.0.0.1:${PG_PORT}/${db}`;

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(RUN_DIR, { recursive: true });

/** Sintetički sertifikati za lažni PFR: CA, serverski (localhost) i klijentski .p12 u fajlu sa "tajnama". */
export function certs(): { dir: string; ca: string; key: string; crt: string; secrets: string } {
  const dir = path.join(RUN_DIR, 'certs');
  const f = (n: string) => path.join(dir, n);
  if (!existsSync(f('secrets.env'))) {
    mkdirSync(dir, { recursive: true });
    const o = (...a: string[]) => execFileSync('openssl', a, { stdio: 'pipe' });
    o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', '/CN=Perf Test CA', '-keyout', f('ca.key'), '-out', f('ca.crt'));
    for (const [n, cn] of [['server', 'localhost'], ['client', 'perf-client']] as const) {
      o('req', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${cn}`, '-keyout', f(`${n}.key`), '-out', f(`${n}.csr`));
      writeFileSync(f(`${n}.ext`), n === 'server' ? 'subjectAltName=DNS:localhost,IP:127.0.0.1\n' : 'extendedKeyUsage=clientAuth\n');
      o('x509', '-req', '-in', f(`${n}.csr`), '-CA', f('ca.crt'), '-CAkey', f('ca.key'), '-CAcreateserial', '-days', '30', '-extfile', f(`${n}.ext`), '-out', f(`${n}.crt`));
    }
    o('pkcs12', '-export', '-inkey', f('client.key'), '-in', f('client.crt'), '-passout', 'pass:perf-lozinka', '-out', f('client.p12'));
    writeFileSync(
      f('secrets.env'),
      `ESIR_TEST_SERTIFIKAT_PFX=${f('client.p12')}\nESIR_TEST_SERTIFIKAT_PFX_LOZINKA=perf-lozinka\nESIR_TEST_SERTIFIKAT_PAK=PERF-LAZNI-PAK\n`,
    );
  }
  return { dir, ca: f('ca.crt'), key: f('server.key'), crt: f('server.crt'), secrets: f('secrets.env') };
}

export async function sql<T extends pg.QueryResultRow>(connectionString: string, text: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** Sveža (ili postojeća, uz `keep`) baza sa pravim migracijama. */
export async function napraviBazu(db: string, keep = false): Promise<void> {
  const su = url('postgres', 'postgres');
  const postoji = (await sql(su, 'SELECT 1 FROM pg_database WHERE datname = $1', [db])).length > 0;
  if (postoji && !keep) await sql(su, `DROP DATABASE ${db} WITH (FORCE)`);
  if (!postoji || !keep) {
    await sql(su, `CREATE DATABASE ${db} OWNER esir_owner`);
    await sql(su, `REVOKE CONNECT ON DATABASE ${db} FROM PUBLIC`);
    await sql(su, `GRANT CONNECT ON DATABASE ${db} TO esir_owner, esir_app`);
  }
  await pokreniMigracije(url('esir_owner', db));
  await sql(url('postgres', db), 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
}

export function machine(): Record<string, unknown> {
  return {
    cpu: cpus()[0]?.model,
    cores: cpus().length,
    ramGB: Math.round(totalmem() / 2 ** 30),
    node: process.version,
    kernel: readFileSync('/proc/version', 'utf8').split(' ')[2],
  };
}

export function save(name: string, data: unknown): void {
  writeFileSync(path.join(OUT_DIR, `${name}.json`), JSON.stringify(data, null, 2) + '\n');
}

export const log = (...a: unknown[]): void => {
  process.stdout.write(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n');
};
