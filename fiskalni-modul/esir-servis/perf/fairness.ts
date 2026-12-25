/**
 * Scenario e. (1) API: organizacija A šalje talas (c=400), B šalje 2 zahteva/s: kašnjenje i greške B.
 * (2) Worker: A ima zaostatak nepoznatih ishoda; koliko B čeka na isporuku događaja (obilazak je redom po organizaciji).
 */
import { appDb, byStatus, call, pfrCall, pool, provision, sale, sleep, stack, type Org, type Res } from './lib/harness.js';
import { log, machine, napraviBazu, save, sql, url } from './lib/env.js';
import { lat } from './lib/stats.js';

const DB = 'esir_fair';
await napraviBazu(DB);
let s = await stack(DB, { name: 'fairness', workers: 0 });
const db = appDb(DB);
const A = await provision(db, 'Fair A');
const B = await provision(db, 'Fair B');
await pool(10, 5, (i) => call(s.base, (i % 2 ? A : B).key, 'POST', '/v1/receipts', sale((i % 2 ? A : B).salesPoints[0]!, `warm-${i}`)));

let seq = 0;
async function probe(o: Org, rate: number, until: () => boolean): Promise<Res[]> {
  const all: Promise<Res>[] = [];
  while (!until()) {
    all.push(call(s.base, o.key, 'POST', '/v1/receipts', sale(o.salesPoints[0]!, `b-${seq++}`)));
    await sleep(1000 / rate);
  }
  return Promise.all(all);
}

const api: Record<string, unknown>[] = [];
for (const [latency, n, c] of [[2500, 3000, 400], [0, 3000, 400], [2500, 4000, 1000]] as const) {
  await pfrCall(s.pfr.port, '/__config', { latencyMs: latency, jitterMs: latency ? 400 : 0 });
  const t0 = Date.now();
  const base = await probe(B, 2, () => Date.now() - t0 > 15_000);
  let done = false;
  const t1 = Date.now();
  const burst = pool(n, c, (i) => call(s.base, A.key, 'POST', '/v1/receipts', sale(A.salesPoints[0]!, `a-${latency}-${c}-${i}`))).then((r) => {
    done = true;
    return r;
  });
  await sleep(500);
  const during = await probe(B, 2, () => done);
  const ra = await burst;
  const row = {
    pfrLatencyMs: latency,
    orgA: { n, concurrency: c, wallSec: (Date.now() - t1) / 1000, latency: lat(ra.map((x) => x.ms)), statuses: byStatus(ra) },
    orgB_alone: { latency: lat(base.map((x) => x.ms)), statuses: byStatus(base) },
    orgB_duringBurst: { latency: lat(during.map((x) => x.ms)), statuses: byStatus(during) },
  };
  api.push(row);
  log(row);
  save('fairness', { machine: machine(), api });
}
await s.stop();

// (2) Worker: A dobija 100 nepoznatih ishoda (503 bez potpisa), pa worker radi; B izda jedan račun svakih 10 s.
s = await stack(DB, { name: 'fairness-w', workers: 0, env: { PERF_QUIET_MS: '10000' } });
await sql(url('postgres', DB), 'UPDATE outbox SET processed_at = now() WHERE processed_at IS NULL');
await pfrCall(s.pfr.port, '/__config', { latencyMs: 50, jitterMs: 0, failTagPrefix: 'stuck-' });
const nStuck = 100;
await pool(nStuck, 20, (i) => call(s.base, A.key, 'POST', '/v1/receipts', sale(A.salesPoints[0]!, `stuck-${i}`)));
await pfrCall(s.pfr.port, '/__config', { latencyMs: 2500, jitterMs: 400, failTagPrefix: '' });
const { start } = await import('./lib/harness.js');
const worker = await start('server.ts', ['worker'], { DATABASE_URL: url('esir_app', DB), PFR_PORT: String(s.pfr.port), PERF_QUIET_MS: '10000' }, 'fairness-worker');
const t0 = Date.now();
let i = 0;
while (Date.now() - t0 < 420_000) {
  await call(s.base, B.key, 'POST', '/v1/receipts', sale(B.salesPoints[0]!, `bw-${i++}`));
  const [r] = await sql<{ n: number }>(url('postgres', DB), `SELECT count(*)::int n FROM receipts WHERE order_ref LIKE 'PERF-stuck-%' AND state <> 'FISCALIZED'`);
  if (r!.n === 0) break;
  await sleep(10_000);
}
await sleep(15_000);
const delays = await sql<{ d: number; processed: boolean }>(
  url('postgres', DB),
  `SELECT extract(epoch FROM coalesce(processed_at, now()) - created_at)::float8 d, processed_at IS NOT NULL processed
     FROM outbox WHERE organization_id = $1 AND kind = 'racun.fiskalizovan' AND created_at >= to_timestamp($2)`,
  [B.org, t0 / 1000],
);
const workerResult = {
  orgA_stuck: nStuck,
  resolvedAllAfterSec: Math.round((Date.now() - t0) / 1000),
  orgB_outboxDelaySec: lat(delays.map((x) => x.d)),
  orgB_undelivered: delays.filter((x) => !x.processed).length,
  workerTicksSec: worker.ticks.map((t) => Math.round(t.ms / 100) / 10),
  baselineNote: 'bez zaostatka A isporuka je <= interval obilaska (5 s)',
};
log(workerResult);
save('fairness', { machine: machine(), api, worker: workerResult });
await worker.stop();
await db.zatvori();
await s.stop();
process.exit(0);
