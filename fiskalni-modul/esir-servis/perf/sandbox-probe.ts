/**
 * Mala proba kašnjenja na PRAVOM sandbox-u PU kroz pravi `src/main-api.ts`: tačno 30 računa za obuku, najviše 3
 * istovremeno (deljen sandbox, ne povećavati). Traži ESIR_SANDBOX_ENV, NODE_USE_ENV_PROXY=1, ESIR_EXTRA_CA_FILES,
 * ESIR_IB, ESIR_VERZIJA. Ispisuje samo statuse, kodove grešaka i vremena; nikad tajne ni odgovor PFR-a.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { parsirajEnvFajl } from '../src/ports/file-secret-store.js';
import { napraviApiKljuc, napraviObveznika, napraviOrganizaciju, napraviProdajnoMesto, napraviProstor } from '../src/tenancy/provisioning.js';
import { appDb, byStatus, call, pool, sleep, type Res } from './lib/harness.js';
import { log, napraviBazu, OUT_DIR, PERF_DIR, save, sql, url } from './lib/env.js';
import { lat } from './lib/stats.js';

const N = 30;
const C = 3;
const envFile = process.env.ESIR_SANDBOX_ENV;
if (!envFile || process.env.NODE_USE_ENV_PROXY !== '1') throw new Error('nedostaje ESIR_SANDBOX_ENV / NODE_USE_ENV_PROXY=1');
const jid = parsirajEnvFajl(await readFile(envFile, 'utf8')).get('ESIR_SANDBOX_JID');
if (!jid) throw new Error('nema ESIR_SANDBOX_JID');

const DB = 'esir_probe';
await napraviBazu(DB);
const PORT = 3917;
const apiLog: string[] = [];
const api = spawn(process.execPath, ['--import', 'tsx', path.join(PERF_DIR, '../src/main-api.ts')], {
  env: { ...process.env, DATABASE_URL: url('esir_app', DB), PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
api.stdout.on('data', (d: Buffer) => apiLog.push(d.toString()));
api.stderr.on('data', (d: Buffer) => apiLog.push(d.toString()));
const base = `http://127.0.0.1:${PORT}`;
try {
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
  }
  const db = appDb(DB);
  const org = await napraviOrganizaciju(db, 'Sandbox probe');
  const obveznikId = await napraviObveznika(db, org, { pib: '100000001', naziv: 'PROBA DOO' });
  const prostorId = await napraviProstor(db, org, { obveznikId, sifra: 'P1', naziv: 'Proba' });
  const sp = await napraviProdajnoMesto(db, org, { prostorId, sifra: 'K1', naziv: 'Proba', okruzenje: 'sandbox', pfrUrl: 'https://vsdc.sandbox.suf.purs.gov.rs', tajnaRef: 'sandbox', jid, taxMap: {} });
  const key = (await napraviApiKljuc(db, org, { naziv: 'probe', okruzenje: 'test' })).kljuc;

  const status = await call(base, key, 'GET', '/v1/status');
  const pfr = (status.body as { sales_points?: { pfr: { ok: boolean; error: string | null; tax_rates: { label: string; rate_percent: string }[] } }[] }).sales_points?.[0]?.pfr;
  if (!pfr?.ok) throw new Error(`status nije ok: ${status.status} ${pfr?.error ?? JSON.stringify(status.body.error)}`);
  const label = (pfr.tax_rates.find((t) => t.rate_percent === '20.00') ?? pfr.tax_rates.find((t) => Number(t.rate_percent) > 0))!.label;
  await db.uOrganizaciji(org, (tx) => tx.query('UPDATE sales_points SET tax_map = $2::jsonb WHERE id = $1', [sp, JSON.stringify({ S20: label })]));

  const run = Date.now();
  const t0 = performance.now();
  const res: Res[] = await pool(N, C, (i) =>
    call(base, key, 'POST', '/v1/receipts', {
      type: 'training', sales_point_id: sp, order_ref: `PROBA-${run}-${i}`, cashier: 'Perf Test',
      items: [{ name: 'Probna stavka kom', quantity: '1', unit_price: '100.00', tax_category: 'S20' }],
      payments: [{ method: 'card', amount: '100.00' }],
    }),
  );
  const wall = (performance.now() - t0) / 1000;
  const su = url('postgres', DB);
  const pfrMs = await sql<{ ms: number }>(su, `SELECT extract(epoch FROM b.at - a.at)::float8 * 1000 ms FROM receipt_events a JOIN receipt_events b ON b.receipt_id = a.receipt_id AND b.event = 'izdat' WHERE a.event = 'slanje'`);
  const states = await sql(su, 'SELECT state, count(*)::int n FROM receipts GROUP BY state');
  const problems = await sql(su, `SELECT event, from_state, to_state, left(detail, 300) detail, count(*)::int n FROM receipt_events WHERE event NOT IN ('primljen','pripremljen','slanje','izdat','dovrsen') GROUP BY 1,2,3,4`);
  const logLines = apiLog.join('').split('\n').filter((l) => /"nivo":"(warn|error)"|429|503/.test(l) && !/"status":200/.test(l)).filter((l) => /"nivo":"(warn|error)"/.test(l)).slice(0, 40);
  const out = {
    date: new Date().toISOString(), n: N, concurrency: C, type: 'training', wallSec: +wall.toFixed(1), throughputPerSec: +(N / wall).toFixed(2),
    endToEndMs: lat(res.map((x) => x.ms)), pfrCallMs: lat(pfrMs.map((x) => x.ms)), statuses: byStatus(res),
    errors: res.filter((x) => x.status !== 201).map((x) => ({ status: x.status, error: x.body.error, receiptStatus: x.body.status })),
    states, events: problems, warnings: logLines,
  };
  save('sandbox', out);
  log(out);
  await db.zatvori();
} catch (e) {
  log('probe failed', String(e));
  log(apiLog.join('').split('\n').filter((l) => /"nivo":"(warn|error)"/.test(l)).slice(0, 20).join('\n'));
  process.exitCode = 1;
} finally {
  writeFileSync(path.join(OUT_DIR, 'sandbox-api.log'), apiLog.join(''));
  api.kill('SIGTERM');
}
