/** Scenario a: 1000 POST /v1/receipts (5 stavki) pri konkurentnosti 10/50/200; plus kapacitet uz PFR bez kašnjenja. */
import { appDb, byStatus, call, pfrCall, pool, profile, provision, sale, sleep, stack } from './lib/harness.js';
import { log, machine, napraviBazu, save, sql, url } from './lib/env.js';
import { lat, pgCpu, procCpu, resetStatements, statements } from './lib/stats.js';

const DB = 'esir_perf';
const N = Number(process.env.BURST_N ?? 1000);

await napraviBazu(DB);
const s = await stack(DB, { name: 'burst' });
const db = appDb(DB);
const o = await provision(db, 'Burst org', 1);
const sp = o.salesPoints[0]!;
await pool(20, 5, (i) => call(s.base, o.key, 'POST', '/v1/receipts', sale(sp, `warm-${i}`)));

const pending = async () => (await sql<{ n: number }>(url('postgres', DB), 'SELECT count(*)::int n FROM outbox WHERE processed_at IS NULL'))[0]!.n;

const runs = [
  { name: 'pfr2500_c10', c: 10, latency: 2500, jitter: 400 },
  { name: 'pfr2500_c50', c: 50, latency: 2500, jitter: 400 },
  { name: 'pfr2500_c200', c: 200, latency: 2500, jitter: 400 },
  { name: 'pfr0_c10', c: 10, latency: 0, jitter: 0 },
  { name: 'pfr0_c50', c: 50, latency: 0, jitter: 0 },
  { name: 'pfr0_c200', c: 200, latency: 0, jitter: 0 },
];
const results: Record<string, unknown>[] = [];
for (const r of runs) {
  // Zaostali događaji prethodnog prolaza ne ulaze u merenje.
  await sql(url('postgres', DB), 'UPDATE outbox SET processed_at = now() WHERE processed_at IS NULL');
  await pfrCall(s.pfr.port, '/__reset', {});
  await pfrCall(s.pfr.port, '/__config', { latencyMs: r.latency, jitterMs: r.jitter });
  await resetStatements(DB);
  await s.api.stats();
  const prof = r.name === 'pfr0_c50';
  if (prof) await profile(s.api, 'profile-start');
  const cpu0 = { api: procCpu(s.api.p.pid!), pg: pgCpu(), worker: procCpu(s.workers[0]!.p.pid!) };
  const t0 = performance.now();
  const res = await pool(N, r.c, (i) => call(s.base, o.key, 'POST', '/v1/receipts', sale(sp, `${r.name}-${i}`)));
  const wall = (performance.now() - t0) / 1000;
  const cpu1 = { api: procCpu(s.api.p.pid!), pg: pgCpu(), worker: procCpu(s.workers[0]!.p.pid!) };
  const cpuProfile = prof ? await profile(s.api, 'profile-stop') : undefined;
  const api = await s.api.stats();
  const st = await statements(DB);
  const backlog = await pending();
  const pfr = await pfrCall(s.pfr.port, '/__stats');
  const [dbc] = await sql<Record<string, number>>(
    url('postgres', DB),
    `SELECT count(*)::int receipts, count(*) FILTER (WHERE state = 'FISCALIZED')::int fiscalized,
            count(DISTINCT order_ref)::int distinct_sales, count(DISTINCT pfr_number)::int distinct_pfr,
            count(DISTINCT request_id)::int distinct_request_ids
       FROM receipts WHERE order_ref LIKE $1`,
    [`PERF-${r.name}-%`],
  );
  const ok = res.filter((x) => x.status === 201);
  const row = {
    run: r.name,
    n: N,
    concurrency: r.c,
    pfrLatencyMs: r.latency,
    wallSec: +wall.toFixed(1),
    throughputPerSec: +(ok.length / wall).toFixed(1),
    latency: lat(ok.map((x) => x.ms)),
    statuses: byStatus(res),
    apiCpuMsPerReceipt: +(((cpu1.api - cpu0.api) / N) * 1000).toFixed(1),
    apiCpuCoresUsed: +((cpu1.api - cpu0.api) / wall).toFixed(2),
    pgCpuMsPerReceipt: +(((cpu1.pg - cpu0.pg) / N) * 1000).toFixed(1),
    pgCpuCoresUsed: +((cpu1.pg - cpu0.pg) / wall).toFixed(2),
    workerCpuSec: +(cpu1.worker - cpu0.worker).toFixed(1),
    dbExecMsPerReceipt: +(st.totalExecMs / N).toFixed(1),
    sqlStatementsPerReceipt: +(st.calls / N).toFixed(1),
    api,
    outboxBacklogAtEnd: backlog,
    pfr,
    db: dbc,
    topStatements: st.top,
    ...(cpuProfile ? { cpuProfile } : {}),
  };
  results.push(row);
  log(r.name, { tput: row.throughputPerSec, lat: row.latency, statuses: row.statuses, apiCpu: row.apiCpuMsPerReceipt, pgCpu: row.pgCpuMsPerReceipt, stmts: row.sqlStatementsPerReceipt, backlog, loop: api, pfrDup: [pfr.salesSigned, pfr.salesWithMoreThanOneInvoice, pfr.requestIdsWithMoreThanOneInvoice], db: dbc });
  save('burst', { machine: machine(), results });
}

// Brzina pražnjenja outbox-a: koliko događaja worker isporuči za 30 s.
await sql(url('postgres', DB), `UPDATE outbox SET processed_at = NULL, available_at = now() WHERE id IN (SELECT id FROM outbox ORDER BY id DESC LIMIT 1000)`);
const a = await pending();
await sleep(30_000);
const b = await pending();
const drain = { pendingBefore: a, pendingAfter30s: b, eventsPerSec: +((a - b) / 30).toFixed(1), ticks: s.workers[0]!.ticks.slice(-6).map((t) => Math.round(t.ms)) };
log('outbox drain', drain);
save('burst', { machine: machine(), results, outboxDrain: drain });
await db.zatvori();
await s.stop();
process.exit(0);
