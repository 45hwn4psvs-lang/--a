import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import path from 'node:path';
import { Db } from '../../src/db/db.js';
import { napraviApiKljuc, napraviObveznika, napraviOrganizaciju, napraviProdajnoMesto, napraviProstor } from '../../src/tenancy/provisioning.js';
import { OUT_DIR, PERF_DIR, url } from './env.js';

export interface Child {
  p: ChildProcess;
  port: number;
  ticks: { ms: number; at: number; orgs: Record<string, unknown>[] }[];
  stats(): Promise<{ rssMB: number; loopP99Ms: number; loopMaxMs: number }>;
  stop(): Promise<void>;
}

export function profile(c: Child, cmd: 'profile-start' | 'profile-stop'): Promise<unknown> {
  return new Promise((res) => {
    const h = (m: { profiled?: unknown }) => {
      if (m.profiled) {
        c.p.off('message', h);
        res(m.profiled);
      }
    };
    c.p.on('message', h);
    c.p.send({ cmd });
  });
}

export async function start(script: 'fake-pfr.ts' | 'server.ts', args: string[], env: Record<string, string>, name: string): Promise<Child> {
  const p = fork(path.join(PERF_DIR, script), args, {
    execArgv: ['--import', 'tsx'],
    env: { ...process.env, NODE_OPTIONS: '', NODE_USE_ENV_PROXY: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const logf = createWriteStream(path.join(OUT_DIR, `${name}.log`));
  p.stdout?.pipe(logf, { end: false });
  p.stderr?.pipe(logf, { end: false });
  const child: Child = {
    p,
    port: 0,
    ticks: [],
    stats: () =>
      new Promise((res) => {
        const h = (m: { stats?: never }) => {
          if (m.stats) {
            p.off('message', h);
            res(m.stats);
          }
        };
        p.on('message', h);
        p.send({ cmd: 'stats' });
      }),
    stop: () =>
      new Promise((res) => {
        if (p.exitCode !== null) return res();
        p.once('exit', () => res());
        p.kill('SIGKILL');
      }),
  };
  await new Promise<void>((res, rej) => {
    p.once('exit', (c) => rej(new Error(`${name} exited ${c}, see out/${name}.log`)));
    p.on('message', (m: { port?: number; tick?: Child['ticks'][number] }) => {
      if (m.tick) child.ticks.push(m.tick);
      if (m.port !== undefined) {
        child.port = m.port;
        res();
      }
    });
  });
  p.removeAllListeners('exit');
  return child;
}

export async function pfrCall(port: number, p: string, body?: object): Promise<Record<string, number>> {
  return new Promise((res, rej) => {
    const r = httpsRequest({ host: '127.0.0.1', port, path: p, method: body ? 'POST' : 'GET', rejectUnauthorized: false, agent: false }, (o) => {
      let t = '';
      o.on('data', (d) => (t += d));
      o.on('end', () => res(JSON.parse(t) as Record<string, number>));
    });
    r.on('error', rej);
    r.end(body ? JSON.stringify(body) : undefined);
  });
}

export interface Org {
  org: string;
  salesPoints: string[];
  key: string;
}

/** Organizacija kroz prave provisioning funkcije (uloga esir_app, RLS). */
export async function provision(db: Db, name: string, salesPoints = 1): Promise<Org> {
  const org = await napraviOrganizaciju(db, name);
  const obveznikId = await napraviObveznika(db, org, { pib: String(100000000 + Math.floor(Math.random() * 899999999)), naziv: 'PERF DOO' });
  const prostorId = await napraviProstor(db, org, { obveznikId, sifra: 'P1', naziv: 'Salon' });
  const sps: string[] = [];
  for (let i = 1; i <= salesPoints; i++) {
    sps.push(
      await napraviProdajnoMesto(db, org, {
        prostorId,
        sifra: `K${i}`,
        naziv: `Kasa ${i}`,
        okruzenje: 'sandbox',
        pfrUrl: 'https://vsdc.sandbox.suf.purs.gov.rs',
        tajnaRef: 'test-sertifikat',
        jid: 'AB12CD34',
        taxMap: { S20: 'Ђ', S10: 'Е', Z: 'А' },
      }),
    );
  }
  const key = (await napraviApiKljuc(db, org, { naziv: 'perf', okruzenje: 'test' })).kljuc;
  return { org, salesPoints: sps, key };
}

export const appDb = (database: string): Db => new Db({ connectionString: url('esir_app', database), max: 4 });

/** Normalna prodaja sa 5 stavki; `tag` identifikuje prodaju i na lažnom PFR-u. */
export function sale(sp: string, tag: string): Record<string, unknown> {
  return {
    type: 'normal',
    sales_point_id: sp,
    order_ref: `PERF-${tag}`,
    cashier: 'Perf Test',
    items: Array.from({ length: 5 }, (_, i) => ({ name: i === 0 ? `Artikal #${tag}` : `Artikal ${i} kom`, quantity: '1', unit_price: '240.00', tax_category: 'S20' })),
    payments: [{ method: 'card', amount: '1200.00' }],
  };
}

export interface Res {
  status: number;
  ms: number;
  body: { id?: string; status?: string; invoice_number?: string; error?: { code: string; details?: unknown } } & Record<string, unknown>;
}

export async function call(base: string, key: string, method: string, p: string, body?: unknown, idem?: string): Promise<Res> {
  const t = performance.now();
  try {
    const r = await fetch(base + p, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method === 'POST' ? { 'Idempotency-Key': idem ?? randomUUID() } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const j = (await r.json()) as Res['body'];
    return { status: r.status, ms: performance.now() - t, body: j };
  } catch (e) {
    return { status: 0, ms: performance.now() - t, body: { error: { code: (e as { cause?: { code?: string } }).cause?.code ?? String(e) } } };
  }
}

/** Zatvorena petlja: `n` poslova sa najviše `c` istovremeno. */
export async function pool<T>(n: number, c: number, f: (i: number) => Promise<T>): Promise<T[]> {
  const out: T[] = new Array<T>(n);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(c, n) }, async () => {
      while (i < n) {
        const x = i++;
        out[x] = await f(x);
      }
    }),
  );
  return out;
}

export const byStatus = (r: Res[]): Record<string, number> =>
  r.reduce<Record<string, number>>((a, x) => {
    const k = `${x.status}${x.body.error ? ` ${x.body.error.code}` : ''}`;
    a[k] = (a[k] ?? 0) + 1;
    return a;
  }, {});

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface Stack {
  pfr: Child;
  api: Child;
  workers: Child[];
  base: string;
  stop(): Promise<void>;
}

/** Lažni PFR, API i worker(i) kao zasebni procesi nad bazom `database`. */
export async function stack(database: string, o: { workers?: number; env?: Record<string, string>; pfrEnv?: Record<string, string>; name: string }): Promise<Stack> {
  const pfr = await start('fake-pfr.ts', [], o.pfrEnv ?? {}, `${o.name}-pfr`);
  const env = { DATABASE_URL: url('esir_app', database), PFR_PORT: String(pfr.port), ...(o.env ?? {}) };
  const api = await start('server.ts', ['api'], env, `${o.name}-api`);
  const workers: Child[] = [];
  for (let i = 0; i < (o.workers ?? 1); i++) workers.push(await start('server.ts', ['worker'], env, `${o.name}-worker${i}`));
  return { pfr, api, workers, base: `http://127.0.0.1:${api.port}`, stop: async () => void (await Promise.all([pfr, api, ...workers].map((c) => c.stop()))) };
}
