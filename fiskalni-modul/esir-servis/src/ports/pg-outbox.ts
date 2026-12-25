import type { Dogadjaj, Outbox } from '@e-most/fiskalno-jezgro';
import type { Db } from '../db/db.js';
import { kodiraj } from './codec.js';

/**
 * Outbox na tabeli `outbox` (umesto SQS-a, ADR (i)). Isti ključ događaja se ne upisuje dvaput.
 * TODO(e-most): upis u istoj transakciji kao i račun traži izmenu porta u jezgru (`sacuvaj` i `objavi` zajedno).
 */
export class PgOutbox implements Outbox {
  constructor(
    private readonly db: Db,
    readonly organizationId: string,
  ) {}

  async objavi(d: Dogadjaj): Promise<void> {
    await this.db.uOrganizaciji(this.organizationId, (tx) =>
      tx.query(
        `INSERT INTO outbox (organization_id, event_key, kind, payload) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (organization_id, event_key) DO NOTHING`,
        [this.organizationId, d.kljuc, d.vrsta, JSON.stringify(kodiraj(d))],
      ),
    );
  }
}
