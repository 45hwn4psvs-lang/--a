import pg from 'pg';

const { Pool } = pg;

export type Tx = pg.PoolClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function jeUuid(v: string): boolean {
  return UUID.test(v);
}

export interface DbOpcije {
  connectionString: string;
  max?: number;
  /** Ime aplikacije u pg_stat_activity (api / worker). */
  applicationName?: string;
}

/**
 * Pristup bazi pod ulogom esir_app. Svaka operacija nad podacima tenanta ide kroz `uOrganizaciji`:
 * jedna transakcija, `SET LOCAL app.organization_id` kao prva naredba, pa RLS vidi samo tog tenanta.
 * SET LOCAL važi do kraja transakcije, pa konekcija koja se vrati u pool ne nosi kontekst.
 */
export class Db {
  private readonly pool: pg.Pool;

  constructor(opcije: DbOpcije) {
    this.pool = new Pool({
      connectionString: opcije.connectionString,
      max: opcije.max ?? 20,
      ...(opcije.applicationName ? { application_name: opcije.applicationName } : {}),
    });
    // Greška na praznoj konekciji (npr. restart baze) ne sme da obori proces.
    this.pool.on('error', () => undefined);
  }

  async uOrganizaciji<T>(organizationId: string, posao: (tx: Tx) => Promise<T>): Promise<T> {
    if (!jeUuid(organizationId)) throw new Error('organization_id nije uuid');
    const tx = await this.pool.connect();
    try {
      await tx.query('BEGIN');
      // Literal je bezbedan jer je uuid proveren gore (SET ne prima parametre).
      await tx.query(`SET LOCAL app.organization_id = '${organizationId.toLowerCase()}'`);
      const rezultat = await posao(tx);
      await tx.query('COMMIT');
      return rezultat;
    } catch (e) {
      try {
        await tx.query('ROLLBACK');
      } catch {
        // konekcija je već pokvarena; pool će je odbaciti
      }
      throw e;
    } finally {
      tx.release();
    }
  }

  /** Samo za SECURITY DEFINER funkcije (prijava ključa, pregled posla) i zdravlje: bez konteksta tenanta. */
  async bezOrganizacije<T extends pg.QueryResultRow>(sql: string, parametri: unknown[] = []): Promise<T[]> {
    const r = await this.pool.query<T>(sql, parametri);
    return r.rows;
  }

  async zatvori(): Promise<void> {
    await this.pool.end();
  }
}
