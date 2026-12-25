import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const { Client } = pg;

export const FOLDER_MIGRACIJA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

export interface RezultatMigracija {
  primenjene: string[];
  preskocene: string[];
}

/** Prvi red migracije koja ne sme u transakciju (`CREATE INDEX CONCURRENTLY`). */
const BEZ_TRANSAKCIJE = /^--[ \t]*no-transaction\b/;

/** Naredbe migracije bez transakcije: svaka se šalje zasebno (više u jednom upitu je implicitna transakcija). */
const naredbe = (sql: string): string[] =>
  sql
    .replace(/^\s*--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * Primenjuje migracije redom, svaku u svojoj transakciji (osim označenih sa `-- no-transaction`, čije naredbe
 * moraju biti ponovljive: posle pada se sve izvršavaju opet), pod advisory lock-om (dva pokretanja ne smeju istovremeno).
 * Tabela schema_migrations je infrastrukturna i jedina nema organization_id (ne sadrži podatke tenanta).
 * Promenjena već primenjena migracija je greška (kontrolni zbir).
 */
export async function pokreniMigracije(connectionString: string, folder: string = FOLDER_MIGRACIJA): Promise<RezultatMigracija> {
  const klijent = new Client({ connectionString });
  await klijent.connect();
  const rezultat: RezultatMigracija = { primenjene: [], preskocene: [] };
  try {
    // Bez blokirajućeg `pg_advisory_lock`: proces koji čeka u upitu drži snimak, pa bi ga CONCURRENTLY čekao u krug.
    while (!(await klijent.query<{ ok: boolean }>('SELECT pg_try_advisory_lock(727401) AS ok')).rows[0]?.ok) {
      await new Promise((r) => setTimeout(r, 200));
    }
    await klijent.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const imena = (await readdir(folder)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
    for (const ime of imena) {
      const sql = await readFile(path.join(folder, ime), 'utf8');
      const zbir = createHash('sha256').update(sql).digest('hex');
      const ranije = await klijent.query<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE name = $1', [ime]);
      const red = ranije.rows[0];
      if (red) {
        if (red.checksum !== zbir) throw new Error(`migracija ${ime} je promenjena posle primene`);
        rezultat.preskocene.push(ime);
        continue;
      }
      const transakcija = !BEZ_TRANSAKCIJE.test(sql);
      try {
        if (transakcija) {
          await klijent.query('BEGIN');
          await klijent.query(sql);
        } else {
          for (const n of naredbe(sql)) await klijent.query(n);
        }
        await klijent.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [ime, zbir]);
        if (transakcija) await klijent.query('COMMIT');
      } catch (e) {
        if (transakcija) await klijent.query('ROLLBACK');
        throw new Error(`migracija ${ime} nije uspela: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
      }
      rezultat.primenjene.push(ime);
    }
  } finally {
    try {
      await klijent.query('SELECT pg_advisory_unlock(727401)');
    } catch {
      // konekcija se ionako zatvara
    }
    await klijent.end();
  }
  return rezultat;
}
