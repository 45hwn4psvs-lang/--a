import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pokreniMigracije } from '../src/db/migrate.js';

const koren = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function iz(env: string): Record<string, string> {
  const r: Record<string, string> = {};
  for (const red of env.split('\n')) {
    const m = /^export (\w+)='(.*)'$/.exec(red.trim());
    if (m?.[1] && m[2] !== undefined) r[m[1]] = m[2];
  }
  return r;
}

/**
 * Testovi idu na pravi PostgreSQL 16 kroz ulogu esir_app. Ako su ESIR_TEST_*_URL postavljeni (npr. CI), koristi se taj
 * server; inače se podiže privremeni lokalni klaster (scripts/pg-test-cluster.sh) i ostaje pokrenut radi brzine
 * (ESIR_PG_STOP=1 ga zaustavlja na kraju).
 */
export default async function setup(): Promise<() => void> {
  let pokrenuo = false;
  if (!process.env.ESIR_TEST_APP_URL || !process.env.ESIR_TEST_OWNER_URL) {
    const skripta = path.join(koren, 'scripts/pg-test-cluster.sh');
    const start = spawnSync('bash', [skripta, 'start'], { encoding: 'utf8' });
    if (start.status !== 0) throw new Error(`klaster nije pokrenut: ${start.stderr}`);
    pokrenuo = true;
    const env = spawnSync('bash', [skripta, 'env'], { encoding: 'utf8' });
    Object.assign(process.env, iz(env.stdout));
  }
  const url = process.env.ESIR_TEST_OWNER_URL;
  if (!url) throw new Error('ESIR_TEST_OWNER_URL nije postavljen');
  await pokreniMigracije(url);
  return () => {
    if (pokrenuo && process.env.ESIR_PG_STOP === '1') {
      spawnSync('bash', [path.join(koren, 'scripts/pg-test-cluster.sh'), 'stop']);
    }
  };
}
