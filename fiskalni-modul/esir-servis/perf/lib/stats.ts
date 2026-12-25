import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sql, url } from './env.js';

export interface Lat {
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  mean: number;
}

export function lat(ms: number[]): Lat {
  const s = [...ms].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] ?? 0;
  const r = (x: number) => Math.round(x * 10) / 10;
  return { n: s.length, p50: r(q(0.5)), p95: r(q(0.95)), p99: r(q(0.99)), max: r(s.at(-1) ?? 0), mean: r(s.reduce((a, b) => a + b, 0) / (s.length || 1)) };
}

const TCK = Number(execFileSync('getconf', ['CLK_TCK']).toString());

function stat(pid: number): { ppid: number; own: number; children: number } | undefined {
  try {
    const t = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = t.slice(t.lastIndexOf(')') + 2).split(' ');
    return { ppid: Number(f[1]), own: (Number(f[11]) + Number(f[12])) / TCK, children: (Number(f[13]) + Number(f[14])) / TCK };
  } catch {
    return undefined;
  }
}

/** CPU sekunde procesa (korisničko + sistemsko). */
export const procCpu = (pid: number): number => stat(pid)?.own ?? 0;

/** CPU sekunde celog PostgreSQL klastera za merenja (postmaster, živi i završeni backend-ovi). */
export function pgCpu(): number {
  const base = process.env.PERF_PG_BASE ?? '/var/tmp/esir-perf-pg';
  const postmaster = Number(readFileSync(path.join(base, 'data/postmaster.pid'), 'utf8').split('\n')[0]);
  const pm = stat(postmaster);
  let t = (pm?.own ?? 0) + (pm?.children ?? 0);
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    const s = stat(Number(d));
    if (s?.ppid === postmaster) t += s.own;
  }
  return t;
}

export async function resetStatements(db: string): Promise<void> {
  await sql(url('postgres', db), 'SELECT pg_stat_statements_reset()');
}

export interface Statement {
  calls: number;
  total_ms: number;
  mean_ms: number;
  rows: number;
  query: string;
}

export async function statements(db: string, limit = 8): Promise<{ totalExecMs: number; calls: number; top: Statement[] }> {
  const su = url('postgres', db);
  const uslov = `dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query NOT LIKE '%pg_stat_statements%'`;
  const [z] = await sql<{ t: number; c: number }>(su, `SELECT coalesce(sum(total_exec_time),0)::float8 t, coalesce(sum(calls),0)::float8 c FROM pg_stat_statements WHERE ${uslov}`);
  const top = await sql<Statement & Record<string, unknown>>(
    su,
    `SELECT calls::float8 calls, round(total_exec_time::numeric,1)::float8 total_ms, round(mean_exec_time::numeric,3)::float8 mean_ms,
            rows::float8 rows, left(regexp_replace(query, '\\s+', ' ', 'g'), 220) query
       FROM pg_stat_statements WHERE ${uslov} ORDER BY total_exec_time DESC LIMIT ${limit}`,
  );
  return { totalExecMs: Math.round(z?.t ?? 0), calls: z?.c ?? 0, top };
}
