/** Scenario b: otvorena petlja, RATE računa/s tokom DURATION_S; 10 organizacija, prva dobija 50 % saobraćaja. */
import { appDb, byStatus, call, pfrCall, pool, provision, sale, sleep, stack, type Org, type Res } from './lib/harness.js';
import { log, machine, napraviBazu, save, sql, url } from './lib/env.js';
import { lat, pgCpu, procCpu, resetStatements, statements } from './lib/stats.js';

const DB = 'esir_sust';
const RATE = Number(process.env.RATE ?? 20);
const DUR = Number(process.env.DURATION_S ?? 600);

await napraviBazu(DB);
const s = await stack(DB, { name: 'sustained' });
const db = appDb(DB);
const orgs: Org[] = [];
for (let i = 0; i < 10; i++) orgs.push(await provision(db, `Sust ${i}`));
await pool(20, 5, (i) => call(s.base, orgs[i % 10]!.key, 'POST', '/v1/receipts', sale(orgs[i % 10]!.salesPoints[0]!, `warm-${i}`)));
await resetStatements(DB);

const su = url('postgres', DB);
const results: { at: number; r: Res }[] = [];
const samples: Record<string, unknown>[] = [];
const all: Promise<void>[] = [];
const cpu0 = { api: procCpu(s.api.p.pid!), pg: pgCpu(), worker: procCpu(s.workers[0]!.p.pid!) };
const t0 = Date.now();
let sent = 0;
let inflight = 0;
let lastSample = 0;
const total = RATE * DUR;
while (sent < total) {
  const due = Math.min(total, Math.floor(((Date.now() - t0) / 1000) * RATE) + 1);
  while (sent < due) {
    const i = sent++;
    const o = orgs[i % 2 === 0 ? 0 : 1 + (((i - 1) / 2) % 9)]!;
    inflight++;
    const at = (Date.now() - t0) / 1000;
    all.push(
      call(s.base, o.key, 'POST', '/v1/receipts', sale(o.salesPoints[0]!, `s-${i}`)).then((r) => {
        inflight--;
        results.push({ at, r });
      }),
    );
  }
  if (Date.now() - t0 - lastSample > 30_000) {
    lastSample = Date.now() - t0;
    const [b] = await sql<Record<string, number>>(
      su,
      `SELECT count(*)::int outbox_pending, count(*) FILTER (WHERE organization_id = $1)::int outbox_pending_org0,
              coalesce(extract(epoch FROM now() - min(created_at)),0)::int oldest_s FROM outbox WHERE processed_at IS NULL`,
      [orgs[0]!.org],
    );
    const sample = { t: Math.round(lastSample / 1000), sent, inflight, ...b, api: await s.api.stats(), lastTickMs: Math.round(s.workers[0]!.ticks.at(-1)?.ms ?? 0) };
    samples.push(sample);
    log(sample);
  }
  await sleep(20);
}
await Promise.all(all);
const wall = (Date.now() - t0) / 1000;
const cpu1 = { api: procCpu(s.api.p.pid!), pg: pgCpu(), worker: procCpu(s.workers[0]!.p.pid!) };
const st = await statements(DB);
const [end] = await sql<Record<string, number>>(su, `SELECT count(*)::int outbox_pending, coalesce(extract(epoch FROM now() - min(created_at)),0)::int oldest_s FROM outbox WHERE processed_at IS NULL`);
const [dbc] = await sql<Record<string, number>>(
  su,
  `SELECT count(*)::int receipts, count(*) FILTER (WHERE state = 'FISCALIZED')::int fiscalized, count(DISTINCT (organization_id, order_ref))::int sales FROM receipts WHERE order_ref LIKE 'PERF-s-%'`,
);
const perMinute = [];
for (let m = 0; m * 60 < DUR; m++) perMinute.push({ minute: m + 1, ...lat(results.filter((x) => x.at >= m * 60 && x.at < (m + 1) * 60).map((x) => x.r.ms)) });
const out = {
  machine: machine(),
  rate: RATE,
  durationS: DUR,
  wallS: Math.round(wall),
  sent,
  statuses: byStatus(results.map((x) => x.r)),
  latency: lat(results.map((x) => x.r.ms)),
  perMinute,
  cpuCores: { api: +((cpu1.api - cpu0.api) / wall).toFixed(2), worker: +((cpu1.worker - cpu0.worker) / wall).toFixed(2), pg: +((cpu1.pg - cpu0.pg) / wall).toFixed(2) },
  db: dbc,
  dbExecMsPerReceipt: +(st.totalExecMs / sent).toFixed(1),
  outboxAtEnd: end,
  workerTicksMs: lat(s.workers[0]!.ticks.map((t) => t.ms)),
  pfr: await pfrCall(s.pfr.port, '/__stats'),
  samples,
  topStatements: st.top,
};
save('sustained', out);
log({ ...out, samples: undefined, topStatements: undefined });
await db.zatvori();
await s.stop();
process.exit(0);
