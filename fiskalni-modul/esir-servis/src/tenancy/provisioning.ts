import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ApiProblem } from '../api/errors.js';
import { jeUuid, type Db } from '../db/db.js';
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
  /**
   * Sertifikat (bezbednosni element) mora biti samo za ovaj ESIR: ako ga koristi i neki drugi sistem, niz
   * `totalCounter` ima rupe i alarm `rupa_u_brojacu` ne govori ništa.
   */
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

export interface ZamenaIdentiteta {
  organizacija: string;
  prodajnoMestoId: string;
  /** Nova referenca na tajnu. Stari zapis u SecretStore-u ostaje: njime se proveravaju raniji računi. */
  tajnaRef: string;
  jid?: string;
  pfrUrl?: string;
  vaziDo?: Date;
}

/**
 * Zamena sertifikata (i JID-a ili adrese PFR-a) na prodajnom mestu. Aplikacija nema to pravo (0005), pa radi preko
 * veze administratora baze. Odbija se (409 `unresolved_receipts`, sa spiskom) dok mesto ima nerazrešene račune
 * ili nezavršenu naknadnu proveru; isto štiti i okidač iz migracija 0012 i 0013.
 */
export async function zameniSertifikat(admin: pg.Client, o: ZamenaIdentiteta): Promise<void> {
  if (!jeUuid(o.organizacija) || !jeUuid(o.prodajnoMestoId)) throw new Error('organizacija i prodajno mesto moraju biti uuid');
  await admin.query('BEGIN');
  try {
    await admin.query(`SET LOCAL app.organization_id = '${o.organizacija.toLowerCase()}'`);
    const r = await admin.query<{ public_id: string; state: string; order_ref: string }>(
      `SELECT public_id, state, order_ref FROM receipts
        WHERE organization_id = $1 AND (store = $2 OR fiscal_place_id = $2)
          AND (state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING') OR (state = 'ZA_PREGLED' AND attempts > 0)
            OR EXISTS (SELECT 1 FROM late_check_pending p
                        WHERE p.organization_id = receipts.organization_id AND p.receipt_id = receipts.id AND p.done_at IS NULL))
        ORDER BY created_at, id`,
      [o.organizacija, o.prodajnoMestoId],
    );
    if (r.rows.length) {
      throw new ApiProblem(409, 'unresolved_receipts', `Prodajno mesto ima ${r.rows.length} nerazrešenih ili još neproverenih računa; razrešite ih (cancel, accept ili reject) i sačekajte naknadnu proveru kod PU (24 h posle razrešenja, bez odgovora PFR-a do 7 dana).`, {
        receipts: r.rows.map((x) => ({ receipt_id: x.public_id, state: x.state, order_ref: x.order_ref })),
      });
    }
    const u = await admin.query(
      `UPDATE sales_points SET secret_ref = $3, jid = COALESCE($4, jid), pfr_url = COALESCE($5, pfr_url),
         certificate_valid_until = COALESCE($6, certificate_valid_until) WHERE organization_id = $1 AND id = $2`,
      [o.organizacija, o.prodajnoMestoId, o.tajnaRef, o.jid ?? null, o.pfrUrl ?? null, o.vaziDo ?? null],
    );
    if (u.rowCount !== 1) throw new ApiProblem(404, 'sales_point_not_found', 'Prodajno mesto ne postoji.');
    await admin.query('COMMIT');
  } catch (e) {
    await admin.query('ROLLBACK');
    throw e;
  }
}

/** `operater`: ključ kojim se uz live_ okruženje smeju donositi odluke operatera (accept / reject). */
export async function napraviApiKljuc(db: Db, org: string, o: { naziv: string; okruzenje: OkruzenjeKljuca; operater?: boolean }): Promise<NoviKljuc & { id: string }> {
  const k = napraviKljuc(o.okruzenje);
  const r = await db.uOrganizaciji(org, (tx) =>
    tx.query<{ id: string }>(
      'INSERT INTO api_keys (organization_id, name, environment, key_prefix, key_hash, operator) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [org, o.naziv, o.okruzenje, k.prefiks, k.hash, o.operater ?? false],
    ),
  );
  return { ...k, id: (r.rows[0] as { id: string }).id };
}

export async function opozoviApiKljuc(db: Db, org: string, id: string): Promise<void> {
  await db.uOrganizaciji(org, (tx) => tx.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1', [id]));
}
