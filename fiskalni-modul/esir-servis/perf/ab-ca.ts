/** A/B: kapacitet jednog API procesa uz CA kroz ESIR_EXTRA_CA_FILES (kao sada) i kroz NODE_EXTRA_CA_CERTS. PFR bez kašnjenja. */
import { appDb, byStatus, call, pool, profile, provision, sale, stack } from './lib/harness.js';
import { certs, log, machine, napraviBazu, save } from './lib/env.js';
import { lat, procCpu } from './lib/stats.js';

const DB = 'esir_ab';
const out: Record<string, unknown>[] = [];
for (const mode of ['extra-ca-option', 'env'] as const) {
  await napraviBazu(DB);
  const s = await stack(DB, {
    name: `ab-${mode}`,
    workers: 0,
    env: mode === 'env' ? { PERF_CA_MODE: 'env', NODE_EXTRA_CA_CERTS: certs().ca } : {},
    pfrEnv: { PFR_LATENCY_MS: '0', PFR_JITTER_MS: '0' },
  });
  const db = appDb(DB);
  const o = await provision(db, 'AB');
  await pool(50, 10, (i) => call(s.base, o.key, 'POST', '/v1/receipts', sale(o.salesPoints[0]!, `w-${i}`)));
  await profile(s.api, 'profile-start');
  const cpu = procCpu(s.api.p.pid!);
  const t = performance.now();
  const r = await pool(2000, 50, (i) => call(s.base, o.key, 'POST', '/v1/receipts', sale(o.salesPoints[0]!, `x-${i}`)));
  const wall = (performance.now() - t) / 1000;
  const prof = await profile(s.api, 'profile-stop');
  const row = { mode, perSec: +(2000 / wall).toFixed(1), apiCpuMsPerReceipt: +(((procCpu(s.api.p.pid!) - cpu) / 2000) * 1000).toFixed(1), latency: lat(r.map((x) => x.ms)), statuses: byStatus(r), api: await s.api.stats(), profile: prof };
  out.push(row);
  log({ ...row, profile: (prof as { top: unknown[] }).top.slice(0, 8) });
  await db.zatvori();
  await s.stop();
}
save('ab-ca', { machine: machine(), out });
process.exit(0);
