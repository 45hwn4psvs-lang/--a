/**
 * Puni bazu `esir_big`: 100 organizacija, SEED_TOTAL računa (podrazumevano 1.000.000), jedna organizacija 400.000.
 * Šema su prave migracije. Jedan pravi račun se izda kroz servis (lažni PFR), pa se njegov zapis umnožava
 * grupnim INSERT-om kao esir_owner, pod RLS-om te organizacije (COPY nije dozvoljen uz RLS). Okidači rade.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { appDb, call, pfrCall, pool, provision, sale, stack, type Org } from './lib/harness.js';
import { log, machine, napraviBazu, RUN_DIR, save, sql, url } from './lib/env.js';

const DB = 'esir_big';
const TOTAL = Number(process.env.SEED_TOTAL ?? 1_000_000);
const BIG = Math.round(TOTAL * 0.4);
const ORGS = 100;
const BATCH = 10_000;
const t0 = Date.now();

await napraviBazu(DB);
const s = await stack(DB, { name: 'seed' });
const db = appDb(DB);
await pfrCall(s.pfr.port, '/__config', { latencyMs: 0, jitterMs: 0 });

// Raspodela: org 0 = 40 %, ostalih 99 deli 60 % po Zipf-u (težina 1/i).
const tezine = Array.from({ length: ORGS - 1 }, (_, i) => 1 / (i + 1));
const zbir = tezine.reduce((a, b) => a + b, 0);
const counts = [BIG, ...tezine.map((w) => Math.floor(((TOTAL - BIG) * w) / zbir))];
counts[1]! += TOTAL - counts.reduce((a, b) => a + b, 0);

const orgs: (Org & { count: number })[] = [];
for (let i = 0; i < ORGS; i++) orgs.push({ ...(await provision(db, `Big ${i}`, i === 0 ? 10 : 2)), count: counts[i]! });
const first = await call(s.base, orgs[0]!.key, 'POST', '/v1/receipts', sale(orgs[0]!.salesPoints[0]!, 'template'));
if (first.status !== 201) throw new Error(JSON.stringify(first.body));
await new Promise((r) => setTimeout(r, 7000));
const su = url('postgres', DB);
const [tpl] = await sql<{ payload: Record<string, unknown>; outbox: unknown; size: number }>(
  su,
  `SELECT r.payload, o.payload outbox, pg_column_size(r.payload) size FROM receipts r JOIN outbox o ON o.organization_id = r.organization_id WHERE r.order_ref = 'PERF-template' AND o.kind = 'racun.fiskalizovan'`,
);
const events = await sql<{ event: string; from_state: string | null; to_state: string | null }>(su, 'SELECT event, from_state, to_state FROM receipt_events ORDER BY id');
log('template', { payloadBytesStored: tpl!.size, payloadBytesJson: JSON.stringify(tpl!.payload).length, events: events.map((e) => e.event) });
await s.stop();
await db.zatvori();

await sql(su, `ALTER SYSTEM SET fsync = off`);
await sql(su, `SELECT pg_reload_conf()`);

// Stanja istorije: skoro sve izdato; po malo odbijenih, otkazanih i „za pregled“; 1 % sa dva pokušaja (naknadna provera).
const INSERT = `
WITH g AS (
  SELECT g AS n,
         '7' || lpad($2::text, 4, '0') || lpad(g::text, 12, '0') AS id,
         now() - (($5::int - g)::float8 / $5::int) * interval '365 days' - interval '10 minutes' AS at,
         ($6::text[])[1 + g % array_length($6::text[], 1)] AS sp,
         CASE WHEN g % 2000 = 3 THEN 'REJECTED' WHEN g % 2000 = 5 THEN 'OTKAZAN' WHEN g % 5000 = 11 THEN 'ZA_PREGLED' ELSE 'FISCALIZED' END AS state,
         CASE WHEN g % 100 = 0 THEN 2 WHEN g % 5000 = 11 THEN 0 ELSE 1 END AS attempts
    FROM generate_series($3::int, $4::int) g
), x AS (
  SELECT g.*, $1::uuid AS org, $1::uuid::text || ':seed-' || n AS kljuc, id || '1' AS rid, 'SEED-' || n AS oref,
         'S' || $2 || '-' || n AS pfr, jsonb_build_object('$date', to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS d
    FROM g
), y AS (
  SELECT x.*,
    CASE WHEN state = 'FISCALIZED' THEN
      t || jsonb_build_object('rezultat', (t->'rezultat') || jsonb_build_object('pfrBroj', pfr, 'totalCounter', n, 'brojac', n || '/' || n || 'ПП', 'sdcDateTime', d,
             'verificationUrl', 'https://suf.purs.gov.rs/v/?vl=' || md5(id || 'a') || md5(id || 'b') || md5(id || 'c') || md5(id || 'd') || md5(id || 'e') || md5(id || 'f') || md5(id || 'g') || md5(id || 'h') || md5(id || 'i') || md5(id || 'j') || md5(id || 'k') || md5(id || 'l')))
    ELSE t - 'rezultat' END
    || jsonb_build_object('id', id, 'kljuc', kljuc, 'requestId', rid, 'porudzbina', oref, 'prodavnica', sp, 'fiskalnoMestoId', sp,
         'organizationId', org, 'kreiran', d, 'azuriran', d, 'stanje', state, 'pokusaji', attempts, 'hesTela', md5(id),
         'zahtev', (t->'zahtev') || jsonb_build_object('kljucIdempotentnosti', kljuc, 'porudzbina', oref, 'prodavnica', sp),
         'pokusajiSlanja', CASE attempts
             WHEN 0 THEN '[]'::jsonb
             WHEN 1 THEN jsonb_build_array((t->'pokusajiSlanja'->0) || jsonb_build_object('requestId', rid, 'pocetak', d, 'kraj', d))
             ELSE jsonb_build_array((t->'pokusajiSlanja'->0) || jsonb_build_object('requestId', id || '0', 'pocetak', d, 'kraj', d, 'klasa', 'NIJE_POSLATO'),
                                    (t->'pokusajiSlanja'->0) || jsonb_build_object('broj', 2, 'requestId', rid, 'pocetak', d, 'kraj', d)) END) AS payload
    FROM x, (SELECT $7::jsonb AS t) tt
)
INSERT INTO receipts (id, organization_id, idem_key, request_id, state, invoice_type, transaction_type, store, channel, order_ref, cashier,
                      provider, signing, fiscal_place_id, pfr_number, total_para, attempts, issued_at, version, payload, created_at, updated_at)
SELECT id, org, kljuc, rid, state, 'Normal', 'Sale', sp, 'rucno', oref, 'Perf Test', 'emost', 'v-pfr', sp,
       CASE WHEN state = 'FISCALIZED' THEN pfr END, 120000, attempts, CASE WHEN state = 'FISCALIZED' THEN at END, 4, payload, at, at
  FROM y ORDER BY n`;

const REST = [
  `INSERT INTO receipt_events (organization_id, receipt_id, at, event, from_state, to_state)
   SELECT r.organization_id, r.id, r.created_at, e.event, e.f, e.t FROM receipts r
     CROSS JOIN LATERAL jsonb_to_recordset($2::jsonb) AS e(event text, f text, t text)
    WHERE r.organization_id = current_setting('app.organization_id')::uuid AND r.id BETWEEN $1 AND $3`,
  `INSERT INTO receipt_events (organization_id, receipt_id, at, event)
   SELECT organization_id, id, created_at + interval '24 hours', 'naknadna_24h' FROM receipts
    WHERE organization_id = current_setting('app.organization_id')::uuid AND id BETWEEN $1 AND $2 AND attempts > 1 AND created_at < now() - interval '2 days'`,
  `INSERT INTO idempotency_keys (organization_id, scope, idem_key, body_hash, environment, request_time, receipt_id, created_at, completed_at)
   SELECT r.organization_id, k.scope, k.k, md5(k.k), CASE WHEN k.scope = 'api' THEN 'test' END, r.created_at, r.id, r.created_at, r.created_at
     FROM receipts r CROSS JOIN LATERAL (VALUES ('api', split_part(r.idem_key, ':', 2)), ('core', r.idem_key),
          ('core', 'sandbox:prodaja:' || md5(r.id) || md5(r.order_ref) || '#0.0')) AS k(scope, k)
    WHERE r.organization_id = current_setting('app.organization_id')::uuid AND r.id BETWEEN $1 AND $2`,
  `INSERT INTO outbox (organization_id, event_key, kind, payload, created_at, available_at, attempts, processed_at)
   SELECT organization_id, pfr_number || ':racun.fiskalizovan', 'racun.fiskalizovan', $3::jsonb, created_at, created_at, 1, created_at FROM receipts
    WHERE organization_id = current_setting('app.organization_id')::uuid AND id BETWEEN $1 AND $2 AND state = 'FISCALIZED'`,
];

const stavke = JSON.stringify(events.map((e) => ({ event: e.event, f: e.from_state, t: e.to_state })));
const conns = await Promise.all(
  Array.from({ length: 4 }, async () => {
    const c = new pg.Client({ connectionString: url('esir_owner', DB) });
    await c.connect();
    return c;
  }),
);
const jobs: { ix: number; from: number; to: number }[] = [];
orgs.forEach((o, ix) => {
  for (let from = 1; from <= o.count; from += BATCH) jobs.push({ ix, from, to: Math.min(o.count, from + BATCH - 1) });
});
let done = 0;
let next = 0;
await pool(4, 4, async (w) => {
  const c = conns[w]!;
  while (next < jobs.length) {
    const j = jobs[next++]!;
    const o = orgs[j.ix]!;
    const id = (n: number) => '7' + String(j.ix).padStart(4, '0') + String(n).padStart(12, '0');
    await c.query('BEGIN');
    await c.query(`SET LOCAL app.organization_id = '${o.org}'`);
    await c.query(INSERT, [o.org, j.ix, j.from, j.to, o.count, o.salesPoints, JSON.stringify(tpl!.payload)]);
    await c.query(REST[0]!, [id(j.from), stavke, id(j.to)]);
    await c.query(REST[1]!, [id(j.from), id(j.to)]);
    await c.query(REST[2]!, [id(j.from), id(j.to)]);
    await c.query(REST[3]!, [id(j.from), id(j.to), JSON.stringify(tpl!.outbox)]);
    await c.query('COMMIT');
    done += j.to - j.from + 1;
    if (next % 20 === 0) log(`seeded ${done}/${TOTAL} at ${Math.round((Date.now() - t0) / 1000)}s`);
  }
});
await Promise.all(conns.map((c) => c.end()));
await sql(su, `ALTER SYSTEM RESET fsync`);
await sql(su, `ALTER SYSTEM SET fsync = on`);
await sql(su, `SELECT pg_reload_conf()`);
log('vacuum analyze');
await sql(su, 'VACUUM (ANALYZE)');
await sql(su, 'CHECKPOINT');

const sizes = await sql(su, `SELECT relname, n_live_tup::float8 rows, pg_size_pretty(pg_total_relation_size(relid)) total FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC`);
const [dbsize] = await sql(su, `SELECT pg_size_pretty(pg_database_size(current_database())) size`);
writeFileSync(path.join(RUN_DIR, 'big.json'), JSON.stringify({ orgs }));
const out = { machine: machine(), total: TOTAL, bigOrg: BIG, orgs: ORGS, smallest: counts.at(-1), seedSec: Math.round((Date.now() - t0) / 1000), dbSize: dbsize, tables: sizes };
save('seed', out);
log(out);
process.exit(0);
