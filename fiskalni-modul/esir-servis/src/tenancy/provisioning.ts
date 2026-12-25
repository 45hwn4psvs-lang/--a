import { randomUUID } from 'node:crypto';
import type { Db } from '../db/db.js';
import { napraviKljuc, type NoviKljuc, type OkruzenjeKljuca, type OkruzenjeMesta } from './api-keys.js';

/**
 * Pravljenje tenanta i njegovih podataka. Ide kroz istu ulogu (esir_app) i isti RLS kao i sve ostalo:
 * id organizacije se zadaje unapred, pa SET LOCAL važi i za red u `organizations`.
 * Nema brisanja: ADR (h) traži da se ništa ne briše.
 */
export async function napraviOrganizaciju(db: Db, naziv: string): Promise<string> {
  const id = randomUUID();
  await db.uOrganizaciji(id, (tx) => tx.query('INSERT INTO organizations (id, name) VALUES ($1, $2)', [id, naziv]));
  return id;
}

export async function napraviObveznika(db: Db, org: string, o: { pib: string; naziv: string }): Promise<string> {
  const r = await db.uOrganizaciji(org, (tx) =>
    tx.query<{ id: string }>('INSERT INTO taxpayers (organization_id, pib, name) VALUES ($1, $2, $3) RETURNING id', [org, o.pib, o.naziv]),
  );
  return (r.rows[0] as { id: string }).id;
}

export async function napraviProstor(db: Db, org: string, o: { obveznikId: string; sifra: string; naziv: string; adresa?: string }): Promise<string> {
  const r = await db.uOrganizaciji(org, (tx) =>
    tx.query<{ id: string }>(
      'INSERT INTO premises (organization_id, taxpayer_id, code, name, address) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [org, o.obveznikId, o.sifra, o.naziv, o.adresa ?? null],
    ),
  );
  return (r.rows[0] as { id: string }).id;
}

export interface NovoProdajnoMesto {
  prostorId: string;
  sifra: string;
  naziv: string;
  okruzenje: OkruzenjeMesta;
  pfrUrl: string;
  tajnaRef: string;
  jid?: string;
  vaziDo?: Date;
  /** PIM oznaka → oznaka stope sa PFR-a. */
  taxMap: Record<string, string>;
}

export async function napraviProdajnoMesto(db: Db, org: string, o: NovoProdajnoMesto): Promise<string> {
  const r = await db.uOrganizaciji(org, (tx) =>
    tx.query<{ id: string }>(
      `INSERT INTO sales_points (organization_id, premises_id, code, name, environment, pfr_url, secret_ref, jid, certificate_valid_until, tax_map)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb) RETURNING id`,
      [org, o.prostorId, o.sifra, o.naziv, o.okruzenje, o.pfrUrl, o.tajnaRef, o.jid ?? null, o.vaziDo ?? null, JSON.stringify(o.taxMap)],
    ),
  );
  return (r.rows[0] as { id: string }).id;
}

export async function napraviApiKljuc(db: Db, org: string, o: { naziv: string; okruzenje: OkruzenjeKljuca }): Promise<NoviKljuc & { id: string }> {
  const k = napraviKljuc(o.okruzenje);
  const r = await db.uOrganizaciji(org, (tx) =>
    tx.query<{ id: string }>(
      'INSERT INTO api_keys (organization_id, name, environment, key_prefix, key_hash) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [org, o.naziv, o.okruzenje, k.prefiks, k.hash],
    ),
  );
  return { ...k, id: (r.rows[0] as { id: string }).id };
}

export async function opozoviApiKljuc(db: Db, org: string, id: string): Promise<void> {
  await db.uOrganizaciji(org, (tx) => tx.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [id]));
}
