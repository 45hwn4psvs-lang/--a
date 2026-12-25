/**
 * API ili worker za merenja: pravi moduli iz src/, pravi NodeHttpsPort (mTLS rukovanje po zahtevu), pravi
 * FileSecretStore; jedina zamena je da se adresa sandbox PFR-a prevodi u adresu lažnog PFR-a.
 */
import 'reflect-metadata';
import { Session } from 'node:inspector/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { NestFactory } from '@nestjs/core';
import type { HttpPort } from '@e-most/fiskalno-jezgro';
import { ApiModule } from '../src/api/api.module.js';
import { podesiAplikaciju } from '../src/api/bootstrap.js';
import { ucitajConfig } from '../src/config.js';
import { FileSecretStore } from '../src/ports/file-secret-store.js';
import { NodeHttpsPort, ucitajCa } from '../src/ports/node-https-port.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { WorkerService } from '../src/worker/worker.service.js';
import { certs } from './lib/env.js';

const role = process.argv[2] === 'worker' ? 'worker' : 'api';
const k = certs();
const config = ucitajConfig({
  DATABASE_URL: process.env.DATABASE_URL,
  PORT: '1',
  ESIR_IB: '000',
  ESIR_VERZIJA: '1.0.0',
  ESIR_PFR_TIMEOUT_MS: process.env.ESIR_PFR_TIMEOUT_MS,
  ESIR_DB_POOL_MAX: process.env.ESIR_DB_POOL_MAX,
  ESIR_WORKER_INTERVAL_MS: process.env.ESIR_WORKER_INTERVAL_MS,
});
// Konfiguracija ne dozvoljava mirovanje kraće od 120 s; za ubrzane scenarije se menja posle čitanja.
if (process.env.PERF_QUIET_MS) config.reconcileQuietMs = Number(process.env.PERF_QUIET_MS);

// PERF_CA_MODE=env: CA preko NODE_EXTRA_CA_CERTS (bez opcije `ca` po zahtevu), za A/B merenje.
const port = new NodeHttpsPort(process.env.PERF_CA_MODE === 'env' ? {} : { dodatniCa: [await ucitajCa(k.ca)] });
const http: HttpPort = {
  posalji: (z) => port.posalji({ ...z, url: z.url.replace('https://vsdc.sandbox.suf.purs.gov.rs', `https://localhost:${process.env.PFR_PORT}`) }),
};
const tajne = new FileSecretStore(k.secrets);
const lag = monitorEventLoopDelay({ resolution: 10 });
lag.enable();

let listening = 0;
if (role === 'api') {
  const app = await NestFactory.create(ApiModule.register({ config, http, tajne }), { logger: ['error'] });
  podesiAplikaciju(app, config.serviceVersion);
  await app.listen(0, '127.0.0.1');
  listening = Number(new URL(await app.getUrl()).port);
} else {
  const app = await NestFactory.createApplicationContext(WorkerModule.register({ config, http, tajne, pocetniObilazak: false }), { logger: ['error'] });
  const w = app.get(WorkerService);
  const obidji = w.obidji.bind(w);
  // Samo merenje trajanja obilaska; tajmer iz WorkerService-a zove ovu istu metodu.
  w.obidji = async () => {
    const t = performance.now();
    const r = await obidji();
    if (r.length) process.send?.({ tick: { ms: performance.now() - t, orgs: r, at: Date.now() } });
    return r;
  };
}

/** CPU profil na zahtev (udeo vremena po funkciji, samo za izveštaj). */
let session: Session | undefined;
async function profil(start: boolean): Promise<void> {
  if (start) {
    session = new Session();
    session.connect();
    await session.post('Profiler.enable');
    await session.post('Profiler.start');
    process.send?.({ profiled: true });
    return;
  }
  const { profile } = await session!.post('Profiler.stop');
  const self = new Map<number, number>();
  profile.samples?.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas?.[i] ?? 0)));
  const poFunkciji = new Map<string, number>();
  let ukupno = 0;
  let idle = 0;
  for (const n of profile.nodes) {
    const us = self.get(n.id) ?? 0;
    const f = n.callFrame;
    if (f.functionName === '(idle)') {
      idle += us;
      continue;
    }
    ukupno += us;
    const k = `${f.functionName || '(anon)'} ${f.url.replace(/^.*\/(node_modules|esir-servis|jezgro)\//, '$1/')}:${f.lineNumber + 1}`;
    poFunkciji.set(k, (poFunkciji.get(k) ?? 0) + us);
  }
  const top = [...poFunkciji].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([f, us]) => ({ f, pct: Math.round((1000 * us) / ukupno) / 10 }));
  session!.disconnect();
  process.send?.({ profiled: { busyMs: Math.round(ukupno / 1000), idleMs: Math.round(idle / 1000), top } });
}

process.on('message', (m: { cmd?: string }) => {
  if (m.cmd === 'profile-start') void profil(true);
  if (m.cmd === 'profile-stop') void profil(false);
  if (m.cmd === 'stats') {
    process.send?.({
      stats: { rssMB: Math.round(process.memoryUsage().rss / 2 ** 20), loopP99Ms: Math.round(lag.percentile(99) / 1e6), loopMaxMs: Math.round(lag.max / 1e6) },
    });
    lag.reset();
  }
});
process.on('disconnect', () => process.exit(0));
process.send?.({ port: listening, ready: true });
