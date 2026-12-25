import type pg from 'pg';
import { jeUuid } from '../db/db.js';

export interface WebhookAdresa {
  organizacija: string;
  url: string;
  /** Referenca na tajnu potpisa (`ESIR_WEBHOOK_<REF>_SECRET`); jedna po organizaciji. */
  tajnaRef: string;
  aktivna?: boolean;
}

/**
 * Upisuje ili menja webhook adresu organizacije. Aplikacija ima samo čitanje, pa radi preko veze administratora
 * baze (kao `zameniSertifikat`): tenant ne bira kuda i čijom tajnom worker šalje.
 */
export async function postaviWebhook(admin: pg.Client, a: WebhookAdresa): Promise<void> {
  if (!jeUuid(a.organizacija)) throw new Error('organizacija mora biti uuid');
  await admin.query('BEGIN');
  try {
    await admin.query(`SET LOCAL app.organization_id = '${a.organizacija.toLowerCase()}'`);
    await admin.query(
      `INSERT INTO webhook_endpoints (organization_id, url, secret_ref, active) VALUES ($1, $2, $3, $4)
       ON CONFLICT (organization_id) DO UPDATE SET url = EXCLUDED.url, secret_ref = EXCLUDED.secret_ref, active = EXCLUDED.active`,
      [a.organizacija, a.url, a.tajnaRef, a.aktivna ?? true],
    );
    await admin.query('COMMIT');
  } catch (e) {
    await admin.query('ROLLBACK');
    throw e;
  }
}
