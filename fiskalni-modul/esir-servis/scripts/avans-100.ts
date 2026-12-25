// Opt-in provera na sandbox-u PU KROZ SERVIS (Opus pregled 4, nalaz 2): avans 1.000,00 (oznaka Ж) pa konačni račun
// od 1.000,00 sa `payments: []` (avans pokriva 100 %, PFR-u ide jedno plaćanje 0,00). Izdaje TRI računa (AP, AR, PP).
//   ESIR_IB=… ESIR_VERZIJA=… ESIR_SANDBOX_ENV=… npm run avans:100
// Potrebno isto kao za `npm run uzorci` (bez ../prikaz). Ispisuje brojeve računa ili kodove grešaka; tajne nikad.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Logger } from '@e-most/fiskalno-jezgro';
import { ApiModule } from '../src/api/api.module.js';
import { podesiAplikaciju } from '../src/api/bootstrap.js';
import type { AvansApi, RacunApi, ZatvaranjeApi } from '../src/api/schemas.js';
import type { StatusOdgovor } from '../src/api/status.service.js';
import { ucitajConfig } from '../src/config.js';
import { Db } from '../src/db/db.js';
import { pokreniMigracije } from '../src/db/migrate.js';
import { SANDBOX_PFR_HOST } from '../src/ports/cuvar-pfr-port.js';
import { parsirajEnvFajl } from '../src/ports/file-secret-store.js';
import { JsonLogger } from '../src/ports/json-logger.js';
import { zastitiProces } from '../src/ports/redakcija.js';
import { napraviApiKljuc, napraviObveznika, napraviOrganizaciju, napraviProdajnoMesto, napraviProstor } from '../src/tenancy/provisioning.js';
import { WorkerModule } from '../src/worker/worker.module.js';
import { WorkerService } from '../src/worker/worker.service.js';

const OZNAKA = 'Ж';
const IZNOS = '1000.00';

function odustani(poruka: string): never {
  process.stderr.write(`avans:100: ${poruka}\n`);
  process.exit(1);
}

function pg(komanda: 'start' | 'env'): string {
  const skripta = fileURLToPath(new URL('./pg-test-cluster.sh', import.meta.url));
  const r = spawnSync('bash', [skripta, komanda], { encoding: 'utf8' });
  if (r.status !== 0) odustani(`PostgreSQL klaster: ${r.stderr}`);
  return r.stdout;
}

const { ESIR_IB, ESIR_VERZIJA, ESIR_SANDBOX_ENV, ESIR_EXTRA_CA_FILES } = process.env;
if (!ESIR_IB || !ESIR_VERZIJA || !ESIR_SANDBOX_ENV) odustani('ESIR_IB, ESIR_VERZIJA i ESIR_SANDBOX_ENV su obavezni.');
zastitiProces();
const jid = parsirajEnvFajl(await readFile(ESIR_SANDBOX_ENV, 'utf8')).get('ESIR_SANDBOX_JID');
if (!jid) odustani('ESIR_SANDBOX_JID nije u fajlu sa tajnama.');

pg('start');
const pgEnv = Object.fromEntries([...pg('env').matchAll(/^export (\w+)='(.*)'$/gm)].map((m) => [m[1], m[2]]));
await pokreniMigracije(pgEnv.ESIR_TEST_OWNER_URL as string);
const config = ucitajConfig({
  DATABASE_URL: pgEnv.ESIR_TEST_APP_URL,
  ESIR_IB,
  ESIR_VERZIJA,
  ESIR_VERZIJA_IZRICITA: process.env.ESIR_VERZIJA_IZRICITA,
  ESIR_SANDBOX_ENV,
  ESIR_EXTRA_CA_FILES,
});
const db = new Db({ connectionString: config.databaseUrl, applicationName: 'esir-avans-100' });
const json = new JsonLogger();
const log: Logger = { info: () => undefined, warn: (p, d) => json.warn(p, d), error: (p, d) => json.error(p, d) };
const app = await NestFactory.create(ApiModule.register({ config, db, log }), { logger: ['error'] });
podesiAplikaciju(app, config.serviceVersion);
await app.listen(0, '127.0.0.1');
const osnova = await app.getUrl();
const radnik = await NestFactory.createApplicationContext(
  WorkerModule.register({ config: { ...config, workerIntervalMs: 3_600_000 }, db, log, pocetniObilazak: false }),
  { logger: ['error'] },
);

const pokretanje = randomUUID().slice(0, 8);
const org = await napraviOrganizaciju(db, `Avans 100 ${new Date().toISOString()}`);
const obveznik = await napraviObveznika(db, org, { pib: '100000000', naziv: 'AVANS' });
const prostor = await napraviProstor(db, org, { obveznikId: obveznik, sifra: 'WEB', naziv: 'Internet prodavnica' });
const mesto = (sifra: string, taxMap: Record<string, string>): Promise<string> =>
  napraviProdajnoMesto(db, org, { prostorId: prostor, sifra, naziv: sifra, okruzenje: 'sandbox', pfrUrl: `https://${SANDBOX_PFR_HOST}`, tajnaRef: 'sandbox', jid, taxMap });
const { kljuc } = await napraviApiKljuc(db, org, { naziv: 'avans-100', okruzenje: 'test' });

type Telo = { error?: { code?: string; message?: string; details?: unknown } };

async function api<T>(metod: 'GET' | 'POST', putanja: string, telo?: unknown, idem?: string): Promise<{ status: number; telo: T & Telo }> {
  const r = await fetch(osnova + putanja, {
    method: metod,
    headers: {
      Authorization: `Bearer ${kljuc}`,
      ...(telo !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(idem ? { 'Idempotency-Key': `avans-100-${pokretanje}-${idem}` } : {}),
    },
    ...(telo !== undefined ? { body: JSON.stringify(telo) } : {}),
  });
  return { status: r.status, telo: (await r.json()) as T & Telo };
}

const opis = (r: RacunApi | null | undefined): string =>
  r
    ? `${r.fiscal_type} ${r.transaction}: status=${r.status} invoice_number=${r.invoice_number} counter=${r.counter} reasons=${JSON.stringify(r.reasons)}`
    : 'nije napravljen';

/** Ishod još otvoren (202 ili prolazni 409): worker razrešava, pa isti zahtev pod istim ključem. Najviše 10 min. */
async function izdaj<T>(putanja: string, telo: unknown, idem: string): Promise<{ status: number; telo: T & Telo }> {
  const rok = Date.now() + 10 * 60_000;
  for (;;) {
    const r = await api<T>('POST', putanja, telo, idem);
    const ceka = r.status === 202 || r.telo.error?.code === 'request_in_progress';
    if (!ceka || Date.now() >= rok) return r;
    process.stdout.write('ishod još nije poznat, čeka se worker…\n');
    await new Promise((dalje) => setTimeout(dalje, 20_000));
    await radnik.get(WorkerService).obradiOrganizaciju(org);
  }
}

try {
  const statusMesto = await mesto('STATUS', {});
  const st = await api<StatusOdgovor>('GET', `/v1/status?sales_point_id=${statusMesto}`);
  const pfr = st.telo.sales_points?.[0]?.pfr;
  if (!pfr?.ok) throw new Error(`PFR ne odgovara na status: ${pfr?.error ?? JSON.stringify(st.telo)}`);
  const stope = pfr.tax_rates.filter((s) => s.label === OZNAKA);
  if (!stope.length) throw new Error(`PFR nema oznaku ${OZNAKA} (ima: ${pfr.tax_rates.map((s) => s.label).join(', ')})`);
  process.stdout.write(`oznaka ${OZNAKA}: ${stope.map((s) => `${s.rate_percent} % od ${s.valid_from}`).join('; ')}\n`);

  const a = await izdaj<AvansApi>(
    '/v1/advances',
    {
      sales_point_id: await mesto('K1', { S20: OZNAKA }),
      order_ref: `A100-${pokretanje}`,
      cashier: 'WEB KASA',
      channel: 'web',
      specification: [{ tax_category: 'S20', amount: IZNOS }],
      payments: [{ method: 'wire_transfer', amount: IZNOS }],
    },
    'otvaranje',
  );
  process.stdout.write(`otvaranje: HTTP ${a.status} ${a.telo.error ? JSON.stringify(a.telo.error) : opis(a.telo)}\n`);
  if (a.telo.error || a.telo.status !== 'issued') throw new Error('avans nije izdat; zatvaranje nije pokušano');

  const z = await izdaj<ZatvaranjeApi>(
    `/v1/advances/${a.telo.chain.id}/close`,
    {
      cashier: 'WEB KASA',
      channel: 'web',
      items: [{ name: 'Probna stavka kom', quantity: '1', unit_price: IZNOS, tax_category: 'S20' }],
      payments: [],
    },
    'zatvaranje',
  );
  process.stdout.write(`zatvaranje: HTTP ${z.status}${z.telo.error ? ` ${JSON.stringify(z.telo.error)}` : ''}\n`);
  if (!z.telo.error) {
    process.stdout.write(`  ${opis(z.telo.advance_refund)}\n  ${opis(z.telo.final_receipt)}\n`);
    if (z.telo.final_receipt?.journal) process.stdout.write(`${z.telo.final_receipt.journal}\n`);
  }
  if (z.telo.error || z.telo.final_receipt?.status !== 'issued') process.exitCode = 1;
} catch (e) {
  process.stderr.write(`avans:100: ${e instanceof Error ? e.message : 'nepoznata greška'}\n`);
  process.exitCode = 1;
} finally {
  await radnik.close();
  await app.close();
  await db.zatvori();
}
