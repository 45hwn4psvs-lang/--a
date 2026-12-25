/**
 * Isporuka outbox-a prema lokalnom lažnom primaocu: događaja/s, p95 od upisa do prijema, povrede redosleda i duplikati.
 * Primalac i worker su zasebni procesi. `npm run perf:outbox` (klaster: perf/pg-perf.sh start).
 *   PERF_SCENARIOS=a,b   samo navedeni;  PERF_WORKERS=2   broj workera;  PERF_CAP_S=150   najduže po scenariju
 *   PERF_OUTBOX_WORKER=<putanja>   drugi worker (poređenje sa starim kodom); dobija OUTBOX_ENDPOINTS u env.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { Db } from '../src/db/db.js';
import { napraviOrganizaciju } from '../src/tenancy/provisioning.js';
import { postaviWebhook } from '../src/worker/webhook-endpoint.js';
import { proveriWebhook, ZAGLAVLJE_POTPISA } from '../src/worker/webhook-potpis.js';
import { log, machine, napraviBazu, RUN_DIR, save, sql, url } from './lib/env.js';

type Mode = 'ok' | '500' | 'hang';
interface Tenant { org: string; ref: string; secret: string; mode: Mode; latencyMs: number; events: number }
interface Hit { org: string; bodyOrg: string; key: string; order: string; seq: number; ok: boolean; sig: boolean; at: number }

const self = fileURLToPath(import.meta.url);
const DB = 'esir_outbox_perf';

// ---- primalac ----
function receiver(): void {
  let tenants = new Map<string, Tenant>();
  const hits: Hit[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => (body += d));
    req.on('end', () => {
      const t = tenants.get((req.url ?? '').slice(1));
      if (!t) return void res.writeHead(404).end();
      const b = JSON.parse(body) as { id: string; organization_id: string; data: { porudzbina: string; zapisId: string } };
      const sig = proveriWebhook(t.secret, body, String(req.headers[ZAGLAVLJE_POTPISA.toLowerCase()]), new Date());
      const hit = (ok: boolean) => hits.push({ org: t.org, bodyOrg: b.organization_id, key: b.id, order: b.data.porudzbina, seq: Number(b.data.zapisId), ok, sig, at: Date.now() });
      if (t.mode === 'hang') return void hit(false);
      setTimeout(() => {
        hit(t.mode === 'ok');
        res.writeHead(t.mode === 'ok' ? 200 : 500).end();
      }, t.latencyMs);
    });
  });
  process.on('message', (m: { tenants?: Tenant[]; report?: boolean }) => {
    if (m.tenants) tenants = new Map(m.tenants.map((t) => [t.org, t]));
    if (m.report) process.send?.({ hits });
  });
  server.listen(0, '127.0.0.1', () => process.send?.({ port: (server.address() as AddressInfo).port }));
  process.on('disconnect', () => process.exit(0));
}

// ---- worker (pravi WorkerModule, pravi WebhookSink) ----
async function worker(): Promise<void> {
  await import('reflect-metadata');
  const { NestFactory } = await import('@nestjs/core');
  const { ucitajConfig } = await import('../src/config.js');
  const { WorkerModule } = await import('../src/worker/worker.module.js');
  const config = ucitajConfig({ ...process.env, ESIR_WEBHOOK_ALLOW_HTTP: '1' });
  await NestFactory.createApplicationContext(WorkerModule.register({ config, pocetniObilazak: false, log: { info: () => undefined, warn: () => undefined, error: (p) => process.stderr.write(p + '\n') } }), { logger: ['error'] });
  process.on('disconnect', () => process.exit(0));
  process.send?.({ ready: true });
}

// ---- merenje ----
const child = (script: string, args: string[], env: Record<string, string>): Promise<{ p: ChildProcess; port: number }> =>
  new Promise((res, rej) => {
    const p = fork(script, args, { execArgv: ['--import', 'tsx'], env: { ...process.env, NODE_OPTIONS: '', NODE_USE_ENV_PROXY: '', ...env }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    p.once('exit', (c) => rej(new Error(`${args.join(' ')} exited ${c}`)));
    p.once('message', (m: { port?: number }) => res({ p, port: m.port ?? 0 }));
  });
const kill = (p: ChildProcess): Promise<void> =>
  new Promise((res) => {
    if (p.exitCode !== null) return res();
    p.once('exit', () => res());
    p.kill('SIGKILL');
  });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface Scenario { name: string; tenants: { n: number; events: number; latencyMs: number; mode?: Mode }[]; ratePerSec?: number }
const SCENARIOS: Scenario[] = [
  { name: 'burst_1000_rx20', tenants: [{ n: 1, events: 1000, latencyMs: 20 }] },
  { name: 'burst_1000_rx200', tenants: [{ n: 1, events: 1000, latencyMs: 200 }] },
  { name: 'tenants4_fail500_hang_rx20', tenants: [{ n: 1, events: 250, latencyMs: 20, mode: '500' }, { n: 1, events: 250, latencyMs: 20, mode: 'hang' }, { n: 4, events: 250, latencyMs: 20 }] },
  { name: 'tenants4_fail500_hang_rx200', tenants: [{ n: 1, events: 250, latencyMs: 200, mode: '500' }, { n: 1, events: 250, latencyMs: 200, mode: 'hang' }, { n: 4, events: 250, latencyMs: 200 }] },
  { name: 'steady_50ps_rx20', tenants: [{ n: 1, events: 500, latencyMs: 20 }], ratePerSec: 50 },
];

async function run(s: Scenario): Promise<Record<string, unknown>> {
  await napraviBazu(DB);
  const db = new Db({ connectionString: url('esir_app', DB), max: 4 });
  const admin = new pg.Client({ connectionString: url('esir_owner', DB) });
  await admin.connect();
  const rx = await child(self, ['receiver'], {});
  const tenants: Tenant[] = [];
  for (const g of s.tenants) {
    for (let i = 0; i < g.n; i++) {
      const org = await napraviOrganizaciju(db, `outbox perf ${tenants.length}`);
      const ref = `perf-${tenants.length}`;
      tenants.push({ org, ref, secret: `perf-tajna-${org}`, mode: g.mode ?? 'ok', latencyMs: g.latencyMs, events: g.events });
      await postaviWebhook(admin, { organizacija: org, url: `http://127.0.0.1:${rx.port}/${org}`, tajnaRef: ref });
    }
  }
  rx.p.send({ tenants });
  const secrets = path.join(RUN_DIR, 'webhook-secrets.env');
  writeFileSync(secrets, tenants.map((t) => `ESIR_WEBHOOK_${t.ref.toUpperCase().replace(/-/g, '_')}_SECRET=${t.secret}`).join('\n'), { mode: 0o600 });
  const env = {
    DATABASE_URL: url('esir_app', DB),
    ESIR_WEBHOOK_SECRETS: secrets,
    OUTBOX_ENDPOINTS: JSON.stringify(tenants.map((t) => ({ org: t.org, url: `http://127.0.0.1:${rx.port}/${t.org}`, secret: t.secret }))),
  };
  const workers: ChildProcess[] = [];
  for (let i = 0; i < Number(process.env.PERF_WORKERS ?? 1); i++) {
    workers.push((await child(process.env.PERF_OUTBOX_WORKER ?? self, ['worker'], env)).p);
  }

  // Svaka peta porudžbina ima tri događaja (račun, refundacija, storno), ostale jedan; redom upisa.
  const kinds = ['racun.fiskalizovan', 'refundacija.izvrsena', 'storno.izvrsen'];
  const perTenant = tenants.map((t) => {
    const out: { org: string; key: string; kind: string; payload: string }[] = [];
    for (let o = 0; out.length < t.events; o++) {
      for (let q = 0; q < (o % 5 === 0 ? 3 : 1) && out.length < t.events; q++) {
        const key = `${t.ref}-${o}-${q}:${kinds[q]}`;
        const items = Array.from({ length: 5 }, (_, i) => ({ naziv: `Artikal ${i} kom`, kolicina: 1000, ukupno: 24000 }));
        out.push({ org: t.org, key, kind: kinds[q] as string, payload: JSON.stringify({ kljuc: key, vrsta: kinds[q], zapisId: String(q), porudzbina: `POR-${o}`, organizationId: t.org, stavke: items, razduziZalihe: true }) });
      }
    }
    return out;
  });
  const inserted = new Map<string, number>();
  const insert = async (org: string, rows: (typeof perTenant)[number]): Promise<void> => {
    await db.uOrganizaciji(org, (tx) =>
      tx.query(
        `INSERT INTO outbox (organization_id, event_key, kind, payload)
         SELECT $1, k, v, p::jsonb FROM unnest($2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS t(k, v, p, n) ORDER BY n`,
        [org, rows.map((r) => r.key), rows.map((r) => r.kind), rows.map((r) => r.payload)],
      ),
    );
    const at = Date.now();
    for (const r of rows) inserted.set(r.key, at);
  };
  const start = Date.now();
  if (s.ratePerSec) {
    const rows = perTenant[0] as (typeof perTenant)[number];
    for (let i = 0; i < rows.length; i++) {
      await sleep(start + (i * 1000) / s.ratePerSec - Date.now());
      await insert((rows[i] as { org: string }).org, [rows[i] as (typeof rows)[number]]);
    }
  } else {
    await Promise.all(perTenant.map(async (rows, t) => {
      for (let i = 0; i < rows.length; i += 50) await insert((tenants[t] as Tenant).org, rows.slice(i, i + 50));
    }));
  }

  const healthy = tenants.filter((t) => t.mode === 'ok');
  const expected = healthy.reduce((n, t) => n + t.events, 0);
  const report = (): Promise<Hit[]> =>
    new Promise((res) => {
      rx.p.once('message', (m: { hits: Hit[] }) => res(m.hits));
      rx.p.send({ report: true });
    });
  const cap = Number(process.env.PERF_CAP_S ?? 150) * 1000;
  let hits = await report();
  while (new Set(hits.filter((h) => h.ok).map((h) => h.key)).size < expected && Date.now() - start < cap) {
    await sleep(500);
    hits = await report();
  }
  await sleep(1000); // zakasneli duplikati
  hits = await report();
  const [marked] = await sql<{ n: number }>(url('postgres', DB), 'SELECT count(*)::int n FROM outbox WHERE processed_at IS NOT NULL');
  for (const w of workers) await kill(w);
  await kill(rx.p);
  await admin.end();
  await db.zatvori();

  const first = new Map<string, Hit>();
  let duplicates = 0;
  let violations = 0;
  const lastSeq = new Map<string, number>();
  for (const h of hits.filter((x) => x.ok)) {
    if (first.has(h.key)) {
      duplicates++;
      continue;
    }
    first.set(h.key, h);
    // Prva isporuka događaja q porudžbine sme tek posle prvih isporuka svih ranijih (0..q-1).
    const order = `${h.org}/${h.order}`;
    if (h.seq !== (lastSeq.get(order) ?? -1) + 1) violations++;
    lastSeq.set(order, h.seq);
  }
  const delays = [...first.values()].map((h) => Math.max(0, h.at - (inserted.get(h.key) ?? start))).sort((a, b) => a - b);
  const last = Math.max(start, ...[...first.values()].map((h) => h.at));
  const q = (p: number): number => delays[Math.min(delays.length - 1, Math.floor(p * delays.length))] ?? 0;
  const bad = tenants.filter((t) => t.mode !== 'ok').map((t) => t.org);
  return {
    scenario: s.name,
    workers: workers.length,
    delivered: `${first.size}/${expected}`,
    eventsPerSec: +((first.size / (last - start || 1)) * 1000).toFixed(1),
    p50DelayMs: q(0.5),
    p95DelayMs: q(0.95),
    orderViolations: violations,
    duplicates,
    markedDelivered: marked?.n,
    badSignatureOrTenant: hits.filter((h) => !h.sig || h.org !== h.bodyOrg).length,
    failingEndpointRequests: hits.filter((h) => bad.includes(h.org)).length,
  };
}

if (process.argv[2] === 'receiver') receiver();
else if (process.argv[2] === 'worker') await worker();
else {
  const only = process.env.PERF_SCENARIOS?.split(',');
  const results: Record<string, unknown>[] = [];
  for (const s of SCENARIOS.filter((x) => !only || only.includes(x.name))) {
    const r = await run(s);
    results.push(r);
    log(r);
    save(process.env.PERF_OUT_NAME ?? 'outbox', { machine: machine(), results });
  }
  process.exit(0);
}
