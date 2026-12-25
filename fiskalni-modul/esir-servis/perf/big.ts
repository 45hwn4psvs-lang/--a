/** Scenario c: merenja nad bazom od 1M računa (`seed.ts`). PFR bez kašnjenja osim gde piše. */
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { NestFactory } from '@nestjs/core';
import type { HttpPort } from '@e-most/fiskalno-jezgro';
import pg from 'pg';
import { ucitajConfig } from '../src/config.js';
import { FiscalFactory } from '../src/fiskal/fiscal-factory.js';
import { FileSecretStore } from '../src/ports/file-secret-store.js';
import { NodeHttpsPort, ucitajCa } from '../src/ports/node-https-port.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { WorkerService } from '../src/worker/worker.service.js';
import { byStatus, call, pfrCall, pool, sale, stack, type Org } from './lib/harness.js';
import { certs, log, machine, OUT_DIR, PERF_DIR, RUN_DIR, save, sql, url } from './lib/env.js';
import { lat, pgCpu, procCpu, resetStatements, statements } from './lib/stats.js';

const DB = 'esir_big';
const { orgs } = JSON.parse(readFileSync(path.join(RUN_DIR, 'big.json'), 'utf8')) as { orgs: (Org & { count: number })[] };
const big = orgs[0]!;
const small = orgs.at(-1)!;
const su = url('postgres', DB);
const out: Record<string, unknown> = { machine: machine(), bigOrgReceipts: big.count, smallOrgReceipts: small.count };
const put = (k: string, v: unknown) => {
  out[k] = v;
  log(k, v);
  save('big', out);
};

const s = await stack(DB, { name: 'big', workers: 0 });
await pfrCall(s.pfr.port, '/__config', { latencyMs: 0, jitterMs: 0, getLatencyMs: 0 });

async function measured<T>(f: () => Promise<T>): Promise<{ r: T; wallMs: number; dbMs: number; sqlCalls: number; pgCpuMs: number }> {
  await resetStatements(DB);
  const c0 = pgCpu();
  const t = performance.now();
  const r = await f();
  const wallMs = +(performance.now() - t).toFixed(1);
  const st = await statements(DB, 1);
  return { r, wallMs, dbMs: st.totalExecMs, sqlCalls: st.calls, pgCpuMs: Math.round((pgCpu() - c0) * 1000) };
}

// ── GET /v1/receipts/:id ──
const ids = async (o: Org, n: number) =>
  (await sql<{ public_id: string }>(su, `SELECT public_id FROM receipts WHERE organization_id = $1 AND state = 'FISCALIZED' ORDER BY random() LIMIT $2`, [o.org, n])).map((x) => x.public_id);
for (const [name, o] of [['bigOrg', big], ['smallOrg', small]] as const) {
  const list = await ids(o, 2000);
  for (const c of [1, 50]) {
    const n = c === 1 ? 300 : 3000;
    const cpu0 = procCpu(s.api.p.pid!);
    const m = await measured(() => pool(n, c, (i) => call(s.base, o.key, 'GET', `/v1/receipts/${list[i % list.length]}`)));
    put(`get_${name}_c${c}`, {
      latency: lat(m.r.map((x) => x.ms)), statuses: byStatus(m.r), perSec: Math.round((n / m.wallMs) * 1000),
      apiCpuMs: +(((procCpu(s.api.p.pid!) - cpu0) / n) * 1000).toFixed(2), dbMsPerReq: +(m.dbMs / n).toFixed(2), sqlPerReq: +(m.sqlCalls / n).toFixed(1),
    });
  }
}

// ── nova prodaja i ponovljen zahtev (replay) nad velikom i malom organizacijom ──
for (const [name, o] of [['bigOrg', big], ['smallOrg', small]] as const) {
  const keys: string[] = [];
  const fresh = await measured(() =>
    pool(100, 1, (i) => {
      const k = `big-${name}-${Date.now()}-${i}`;
      keys.push(k);
      return call(s.base, o.key, 'POST', '/v1/receipts', sale(o.salesPoints[0]!, k), k);
    }),
  );
  put(`post_${name}_c1_pfr0`, { latency: lat(fresh.r.map((x) => x.ms)), statuses: byStatus(fresh.r), sqlPerReq: +(fresh.sqlCalls / 100).toFixed(1), dbMsPerReq: +(fresh.dbMs / 100).toFixed(1) });
  const replay = await measured(() => pool(500, 10, (i) => call(s.base, o.key, 'POST', '/v1/receipts', sale(o.salesPoints[0]!, keys[i % 100]!), keys[i % 100]!)));
  put(`replay_${name}_c10`, { latency: lat(replay.r.map((x) => x.ms)), statuses: byStatus(replay.r), sqlPerReq: +(replay.sqlCalls / 500).toFixed(1), dbMsPerReq: +(replay.dbMs / 500).toFixed(2) });
}

// ── avansni lanac: otvaranje i zatvaranje ──
const adv: number[] = [];
const close: number[] = [];
const advStatus: Record<string, number> = {};
for (let i = 0; i < 30; i++) {
  const open = await call(s.base, big.key, 'POST', '/v1/advances', {
    sales_point_id: big.salesPoints[0], order_ref: `ADV-${Date.now()}-${i}`, cashier: 'Perf Test',
    specification: [{ tax_category: 'S20', amount: '600.00' }], payments: [{ method: 'card', amount: '600.00' }],
  });
  adv.push(open.ms);
  advStatus[`open ${open.status}`] = (advStatus[`open ${open.status}`] ?? 0) + 1;
  const chain = (open.body as { chain?: { id: string } }).chain?.id;
  if (!chain) {
    log('advance open', open.status, open.body);
    break;
  }
  const c = await call(s.base, big.key, 'POST', `/v1/advances/${chain}/close`, {
    cashier: 'Perf Test', items: [{ name: 'Roba kom', quantity: '1', unit_price: '1200.00', tax_category: 'S20' }], payments: [{ method: 'card', amount: '600.00' }],
  });
  close.push(c.ms);
  advStatus[`close ${c.status}`] = (advStatus[`close ${c.status}`] ?? 0) + 1;
}
put('advance_bigOrg_pfr0', { open: lat(adv), close: lat(close), statuses: advStatus });

// ── worker poslovi (isti proces, da se svaki korak izmeri) ──
const k = certs();
const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(k.ca)] });
const http: HttpPort = { posalji: (z) => port.posalji({ ...z, url: z.url.replace('https://vsdc.sandbox.suf.purs.gov.rs', `https://localhost:${s.pfr.port}`) }) };
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const app = await NestFactory.createApplicationContext(
  WorkerModule.register({ config: ucitajConfig({ DATABASE_URL: url('esir_app', DB), ESIR_IB: '000', ESIR_VERZIJA: '1.0.0', ESIR_WORKER_INTERVAL_MS: '86400000' }), http, tajne: new FileSecretStore(k.secrets), log: silent, pocetniObilazak: false }),
  { logger: false },
);
const w = app.get(WorkerService);
const factory = app.get(FiscalFactory);
const inner = w as unknown as { upozoriNaZapiseBezMesta(o: string, t: number): Promise<void>; isporuci(o: string): Promise<{ isporuceno: number }>; upozoriNaNerazresene(f: unknown, o: string, t: number): Promise<number> };
const f = factory.forOrg(big.org, 'sandbox');
const step = async (name: string, fn: () => Promise<unknown>) => {
  const m = await measured(fn);
  put(name, { wallMs: m.wallMs, dbExecMs: m.dbMs, sqlCalls: m.sqlCalls, pgCpuMs: m.pgCpuMs, result: m.r });
};
await step('worker_orgsWithWork', () => sql(url('esir_app', DB), 'SELECT count(*)::int n FROM esir_orgs_with_work(now())'));
await step('worker_oporavi_bigOrg', () => f.service.oporavi());
await step('worker_obradiNaCekanju_bigOrg', () => f.service.obradiNaCekanju());
// Tačno 50 dospelih provera (faza 24 h): skidaju se oznake urađenih provera (samo u bazi za merenje).
{
  const x = new pg.Client({ connectionString: su });
  await x.connect();
  await x.query('BEGIN');
  await x.query('SET LOCAL session_replication_role = replica');
  await x.query(`CREATE TEMP TABLE pick ON COMMIT DROP AS SELECT receipt_id FROM late_check_pending p WHERE organization_id = '${big.org}' AND done_at IS NOT NULL ORDER BY receipt_id LIMIT 50`);
  await x.query(`DELETE FROM receipt_events WHERE organization_id = '${big.org}' AND event IN ('naknadna_15m','naknadna_24h') AND receipt_id IN (SELECT receipt_id FROM pick)`);
  await x.query(`UPDATE late_check_pending SET done_at = NULL WHERE organization_id = '${big.org}' AND receipt_id IN (SELECT receipt_id FROM pick)`);
  await x.query('COMMIT');
  await x.end();
}
const [lc] = await sql<{ open: number; due: number }>(su, `SELECT count(*)::int open, count(*) FILTER (WHERE resolved_at <= now() - interval '15 minutes')::int due FROM late_check_pending WHERE done_at IS NULL AND organization_id = $1`, [big.org]);
await pfrCall(s.pfr.port, '/__config', { getLatencyMs: 300 });
await step('worker_lateCheck_bigOrg_get300ms', async () => ({ ...lc, ishod: await f.service.naknadnaProvera() }));
await step('worker_lateCheck_bigOrg_idleTick', () => f.service.naknadnaProvera());
await pfrCall(s.pfr.port, '/__config', { getLatencyMs: 0 });
await step('worker_proveriBrojac_bigOrg', () => f.service.proveriBrojac());
await step('worker_zapisiBezMesta_bigOrg', () => inner.upozoriNaZapiseBezMesta(big.org, Date.now()));
await step('worker_zapisiBezMesta_smallOrg', () => inner.upozoriNaZapiseBezMesta(small.org, Date.now()));
await step('worker_stanjeFiskalizacije_bigOrg', async () => ((await f.service.stanjeFiskalizacije()).zaPregled));
await step('worker_nerazreseni_bigOrg', () => inner.upozoriNaNerazresene(f, big.org, Date.now()));
// Outbox: 2000 dospelih događaja velike organizacije među ~400 000 isporučenih.
await sql(su, `UPDATE outbox SET processed_at = NULL, available_at = now() WHERE id IN (SELECT id FROM outbox WHERE organization_id = $1 ORDER BY id DESC LIMIT 2000)`, [big.org]);
await step('worker_outbox_oneBatch_bigOrg', () => inner.isporuci(big.org));
await step('worker_tick_bigOrgOnly', async () => (await w.obidji()).length);
await sql(su, 'UPDATE outbox SET processed_at = now() WHERE processed_at IS NULL');
// Obilazak kad svih 100 organizacija ima po jedan dospeo događaj (realno pod saobraćajem).
await sql(su, `UPDATE outbox SET processed_at = NULL, available_at = now() WHERE id IN (SELECT max(id) FROM outbox GROUP BY organization_id)`);
await step('worker_tick_100orgs_first', async () => (await w.obidji()).length);
await sql(su, `UPDATE outbox SET processed_at = NULL, available_at = now() WHERE id IN (SELECT max(id) FROM outbox GROUP BY organization_id)`);
await step('worker_tick_100orgs_steady', async () => (await w.obidji()).length);
await app.close();
await s.stop();

// ── lista / pretraga (nema rute u API-ju; put jezgra FiscalService.lista → PgSkladiste.pretrazi) ──
const lists: unknown[] = [];
const sizes = [orgs.at(-1)!, orgs[10]!, orgs[1]!, orgs[0]!];
for (const o of sizes) {
  try {
    const r = await promisify(execFile)(process.execPath, ['--import', 'tsx', path.join(PERF_DIR, 'list-child.ts'), DB, o.org], { env: { ...process.env, NODE_OPTIONS: '' }, maxBuffer: 1 << 24, timeout: 600_000 });
    lists.push({ receipts: o.count, ...JSON.parse(r.stdout.trim().split('\n').at(-1)!) });
  } catch (e) {
    const x = e as { stderr?: string; code?: unknown; signal?: unknown };
    lists.push({ receipts: o.count, failed: `${String(x.code ?? x.signal)}`, error: (x.stderr ?? '').split('\n').filter((l) => /heap|Error|FATAL/i.test(l)).slice(0, 3) });
  }
  put('list_search_core', lists);
}

// ── EXPLAIN (ANALYZE, BUFFERS) pod esir_app sa RLS-om ──
const [row] = await sql<Record<string, string>>(su, `SELECT id, public_id, idem_key, pfr_number, order_ref, request_id, store FROM receipts WHERE organization_id = $1 AND state = 'FISCALIZED' ORDER BY random() LIMIT 1`, [big.org]);
const env = `($2::text IS NULL OR store IN (SELECT id::text FROM sales_points WHERE environment = $2))`;
const Q: [string, string, unknown[]][] = [
  ['auth_api_key', 'SELECT organization_id, api_key_id, environment FROM esir_auth_api_key($1)', ['x'.repeat(64)]],
  ['idZaJavni', 'SELECT id FROM receipts WHERE public_id = $1', [row!.public_id]],
  ['procitaj', 'SELECT payload FROM receipts WHERE id = $1', [row!.id]],
  ['javniIdovi', 'SELECT id, public_id FROM receipts WHERE id = ANY($1::text[])', [[row!.id]]],
  ['poKljucu', 'SELECT payload FROM receipts WHERE idem_key = $1', [row!.idem_key]],
  ['replay_lookup', `SELECT body_hash, environment, receipt_id, request_time, created_at FROM idempotency_keys WHERE scope = 'api' AND idem_key = $1`, ['seed-77']],
  ['poPfrBroju', 'SELECT payload FROM receipts WHERE pfr_number = $1', [row!.pfr_number]],
  ['poOriginalu', 'SELECT payload FROM receipts WHERE original_id = $1 ORDER BY created_at, id', [row!.id]],
  ['poPorudzbini', `SELECT payload FROM receipts WHERE order_ref = $1 AND ${env} ORDER BY created_at, id`, [row!.order_ref, 'sandbox']],
  ['uStanju_recovery', `SELECT payload FROM receipts WHERE state = ANY($1::text[]) AND ${env} ORDER BY created_at, id`, [['SUBMITTING', 'OUTCOME_UNKNOWN', 'RECEIVED'], 'sandbox']],
  ['uStanju_NOT_FISCALIZED', `SELECT payload FROM receipts WHERE state = ANY($1::text[]) AND ${env} ORDER BY created_at, id`, [['NOT_FISCALIZED'], 'sandbox']],
  ['nedovrseni', `SELECT r.payload FROM receipt_finalization f JOIN receipts r ON r.organization_id = f.organization_id AND r.id = f.receipt_id
      WHERE f.finished_at IS NULL AND ($1::text IS NULL OR r.store IN (SELECT id::text FROM sales_points WHERE environment = $1)) ORDER BY r.updated_at, r.id`, ['sandbox']],
  ['zaNaknadnuProveru', `SELECT r.payload FROM late_check_pending p JOIN receipts r ON r.organization_id = p.organization_id AND r.id = p.receipt_id
      WHERE p.done_at IS NULL AND p.resolved_at <= $1::timestamptz - interval '15 minutes' AND esir_late_check_candidate(r.state, r.attempts, r.payload)
        AND esir_late_check_due(r.organization_id, r.id, r.updated_at, $1) AND ($2::text IS NULL OR r.store IN (SELECT id::text FROM sales_points WHERE environment = $2))
      ORDER BY r.updated_at, r.id`, [new Date(), 'sandbox']],
  ['brojaciOd_8d', `SELECT id, COALESCE(payload->'rezultat'->>'signedBy', payload->'rezultat'->>'requestedBy') AS potpisnik, payload->'rezultat'->>'totalCounter' AS brojac, issued_at
      FROM receipts WHERE organization_id = $1 AND state = 'FISCALIZED' AND issued_at >= $2 AND provider = 'emost' AND payload->'rezultat'->>'totalCounter' IS NOT NULL
        AND COALESCE(payload->'rezultat'->>'signedBy', payload->'rezultat'->>'requestedBy') IS NOT NULL AND ($3::text IS NULL OR store IN (SELECT id::text FROM sales_points WHERE environment = $3))`,
    [big.org, new Date(Date.now() - 8 * 86_400_000), 'sandbox']],
  ['zapisiBezProdajnogMesta', `SELECT r.id FROM receipts r WHERE r.state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED')
      AND NOT EXISTS (SELECT 1 FROM sales_points s WHERE s.organization_id = r.organization_id AND s.id::text = r.store)`, []],
  ['outbox_claim', `SELECT id, kind, event_key, payload, attempts FROM outbox WHERE processed_at IS NULL AND available_at <= $1 ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`, [new Date()]],
  ['poRequestId_unused', 'SELECT payload FROM receipts WHERE request_id = $1 OR attempt_request_ids @> to_jsonb($1::text)', [row!.request_id]],
];
const c = new pg.Client({ connectionString: url('esir_app', DB) });
await c.connect();
const summary: unknown[] = [];
let full = '';
async function explain(name: string, q: string, p: unknown[], setup: string[]): Promise<void> {
  await c.query('BEGIN');
  for (const x of setup) await c.query(x);
  await c.query(`EXPLAIN (ANALYZE, BUFFERS) ${q}`, p); // prvo izvršavanje greje keš
  const r = await c.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${q}`, p);
  await c.query('ROLLBACK');
  const lines = r.rows.map((x) => x['QUERY PLAN']);
  full += `\n=== ${name} ===\n${lines.join('\n')}\n`;
  summary.push({
    name,
    execMs: Number(/Execution Time: ([\d.]+)/.exec(lines.join('\n'))?.[1]),
    buffers: /Buffers: (.*)/.exec(lines.join('\n'))?.[1],
    scans: [...new Set(lines.flatMap((l) => /((?:Parallel )?(?:Seq|Index Only|Index|Bitmap Heap|Bitmap Index) Scan(?: Backward)?(?: using \S+)?(?: on \S+)?)/.exec(l)?.[1] ?? []))],
    removed: lines.filter((l) => /Rows Removed/.test(l)).map((l) => l.trim()),
  });
}
for (const [n, q, p] of Q) await explain(n, q, p, [`SET LOCAL app.organization_id = '${big.org}'`]);
await c.end();
// Telo funkcije esir_orgs_with_work, kao njen vlasnik (ista politika system_read).
const c2 = new pg.Client({ connectionString: su });
await c2.connect();
const [fn] = (await c2.query<{ prosrc: string }>(`SELECT prosrc FROM pg_proc WHERE proname = 'esir_orgs_with_work'`)).rows;
await c2.query('BEGIN');
await c2.query('SET LOCAL ROLE esir_system');
const body = fn!.prosrc.replaceAll('p_now', '$1::timestamptz');
const r = await c2.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${body}`, [new Date()]);
await c2.query('ROLLBACK');
await c2.end();
const lines = r.rows.map((x) => x['QUERY PLAN']);
full += `\n=== esir_orgs_with_work (as esir_system) ===\n${lines.join('\n')}\n`;
summary.push({ name: 'esir_orgs_with_work', execMs: Number(/Execution Time: ([\d.]+)/.exec(lines.join('\n'))?.[1]), buffers: /Buffers: (.*)/.exec(lines.join('\n'))?.[1] });
writeFileSync(path.join(OUT_DIR, 'explain.txt'), full);
put('explain', summary);
process.exit(0);
