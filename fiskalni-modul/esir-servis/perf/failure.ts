/**
 * Scenario d: 5 % isteka roka + 2 % 503 od PFR-a (polovina takvih je ipak potpisana). Klijent ponavlja isti
 * Idempotency-Key za svaki odgovor koji nije 201. Dva workera. Provera: nema duplikata, nema izgubljenih.
 * Ubrzano: rok PFR-a 8 s i mirovanje 20 s (u produkciji 90 s i 120 s).
 */
import { randomUUID } from 'node:crypto';
import { appDb, byStatus, call, pfrCall, pool, provision, sale, sleep, stack, type Res } from './lib/harness.js';
import { log, machine, napraviBazu, save, sql, url } from './lib/env.js';
import { lat } from './lib/stats.js';

const DB = 'esir_fail';
const N = Number(process.env.FAIL_N ?? 600);
const C = Number(process.env.FAIL_C ?? 30);
const TIMEOUT = Number(process.env.FAIL_PFR_TIMEOUT_MS ?? 8000);
const QUIET = Number(process.env.FAIL_QUIET_MS ?? 20000);

await napraviBazu(DB);
const s = await stack(DB, { name: 'failure', workers: 2, env: { ESIR_PFR_TIMEOUT_MS: String(TIMEOUT), PERF_QUIET_MS: String(QUIET) } });
const db = appDb(DB);
const orgs = [await provision(db, 'Fail A'), await provision(db, 'Fail B'), await provision(db, 'Fail C')];
await pool(12, 3, (i) => call(s.base, orgs[i % 3]!.key, 'POST', '/v1/receipts', sale(orgs[i % 3]!.salesPoints[0]!, `warm-${i}`)));
await pfrCall(s.pfr.port, '/__reset', {});
await pfrCall(s.pfr.port, '/__config', { timeoutRate: 0.05, errorRate: 0.02, signedOnFault: 0.5 });

const start = Date.now();
let retryMismatch = 0;
const retries: Res[] = [];
const first = await pool(N, C, async (i) => {
  const o = orgs[i % 3]!;
  const key = randomUUID();
  const body = sale(o.salesPoints[0]!, `f-${i}`);
  const r = await call(s.base, o.key, 'POST', '/v1/receipts', body, key);
  if (r.status !== 201) {
    const again = await call(s.base, o.key, 'POST', '/v1/receipts', body, key);
    retries.push(again);
    const id = (x: Res) => x.body.id ?? (x.body.error?.details as { receipt?: { id?: string } } | undefined)?.receipt?.id;
    if (id(r) && id(again) && id(r) !== id(again)) retryMismatch++;
  }
  return r;
});
const sendSec = (Date.now() - start) / 1000;
log('sent', { statuses: byStatus(first), retries: byStatus(retries), retryMismatch, sendSec });

const su = url('postgres', DB);
const states = () => sql<{ state: string; n: number }>(su, `SELECT state, count(*)::int n FROM receipts WHERE order_ref LIKE 'PERF-f-%' GROUP BY state`);
const timeline: unknown[] = [];
const deadline = Date.now() + Number(process.env.FAIL_WAIT_MS ?? 900_000);
while (Date.now() < deadline) {
  const st = await states();
  timeline.push({ t: Math.round((Date.now() - start) / 1000), states: Object.fromEntries(st.map((x) => [x.state, x.n])) });
  if (st.length === 1 && st[0]!.state === 'FISCALIZED') break;
  log('states', timeline.at(-1));
  await sleep(10_000);
}
const resolvedAt = (Date.now() - start) / 1000;
const slow = await sql<{ s: number; attempts: number }>(
  su,
  `SELECT extract(epoch FROM updated_at - created_at)::float8 s, attempts FROM receipts r
    WHERE order_ref LIKE 'PERF-f-%' AND EXISTS (SELECT 1 FROM receipt_events e WHERE e.receipt_id = r.id AND e.event IN ('ishod_nepoznat','nije_fiskalizovan'))`,
);
const [counts] = await sql<Record<string, number>>(
  su,
  `SELECT count(*)::int receipts, count(DISTINCT order_ref)::int sales, count(*) FILTER (WHERE state = 'FISCALIZED')::int fiscalized,
          count(DISTINCT pfr_number)::int pfr_numbers, max(attempts)::int max_attempts FROM receipts WHERE order_ref LIKE 'PERF-f-%'`,
);
const pfr = await pfrCall(s.pfr.port, '/__stats');
const out = {
  machine: machine(),
  settings: { n: N, concurrency: C, pfrTimeoutMs: TIMEOUT, quietMs: QUIET, workers: 2, pfrLatencyMs: 2500 },
  firstResponses: byStatus(first),
  sameKeyRetries: byStatus(retries),
  retryReturnedDifferentReceipt: retryMismatch,
  happyLatency: lat(first.filter((x) => x.status === 201).map((x) => x.ms)),
  unknownOutcomeReceipts: slow.length,
  timeToResolveSec: lat(slow.map((x) => x.s)),
  resentReceipts: slow.filter((x) => x.attempts > 1).length,
  allResolved: timeline.length > 0 && counts!.fiscalized === counts!.receipts,
  allResolvedAfterSec: Math.round(resolvedAt),
  db: counts,
  pfr,
  noDuplicate: pfr.salesWithMoreThanOneInvoice === 0 && pfr.requestIdsWithMoreThanOneInvoice === 0,
  noLost: counts!.receipts === N && counts!.fiscalized === N && pfr.salesSigned === N,
  timeline,
  workerTicksMs: s.workers.map((w) => lat(w.ticks.map((t) => t.ms))),
};
save('failure', out);
log('failure', { ...out, timeline: undefined });
await db.zatvori();
await s.stop();
process.exit(0);
