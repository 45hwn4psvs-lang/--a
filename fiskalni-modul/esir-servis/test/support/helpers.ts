import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import type { Clock, HttpPort, Logger, SecretStore } from '@e-most/fiskalno-jezgro';
import { MemorijskeTajne } from '@e-most/fiskalno-jezgro/testing';
import pg from 'pg';
import { ApiModule } from '../../src/api/api.module.js';
import { podesiAplikaciju } from '../../src/api/bootstrap.js';
import type { Config } from '../../src/config.js';
import { type Db } from '../../src/db/db.js';
import { napraviApiKljuc, napraviObveznika, napraviOrganizaciju, napraviProdajnoMesto, napraviProstor } from '../../src/tenancy/provisioning.js';
import { WorkerModule, type ZameneWorkera } from '../../src/worker/worker.module.js';
import { WorkerService } from '../../src/worker/worker.service.js';

export const APP_URL = (): string => process.env.ESIR_TEST_APP_URL as string;
export const OWNER_URL = (): string => process.env.ESIR_TEST_OWNER_URL as string;

export const TAX_MAP = { S20: 'Ђ', S10: 'Е', Z: 'А' };

export function testConfig(p: Partial<Config> = {}): Config {
  return {
    databaseUrl: APP_URL(),
    port: 0,
    host: '127.0.0.1',
    poolMax: 20,
    orgMaxInFlight: 64,
    worker: { organizacija: 16, ukupno: 32, poOrganizaciji: 8, poAdresi: 8 },
    secretsFile: undefined,
    extraCaFiles: [],
    pfrTimeoutMs: 5000,
    workerIntervalMs: 3_600_000,
    reconcileQuietMs: 120_000,
    idempotencyWaitMs: 10_000,
    idempotencyStaleMs: 120_000,
    outbox: { konkurentnost: 32, poAdresi: 8, grupa: 100, pollMs: 100, zakupMs: 60_000, rokIsporukeMs: 2_000, pragPrekidaca: 5 },
    webhookSecretsFile: undefined,
    webhookAllowHttp: true,
    resenjePU: undefined,
    esirBroj: '000/0.0.0-test',
    serviceVersion: '0.0.0-test',
    ...p,
  };
}

/** Sat koji test pomera ručno (deli ga API i worker). */
export class RucniSat implements Clock {
  constructor(private t = Date.now()) {}
  sad(): Date {
    return new Date(this.t);
  }
  napred(ms: number): void {
    this.t += ms;
  }
}

export const tihiLog: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };

export function tajneZaTest(): SecretStore {
  return new MemorijskeTajne()
    .postavi('test-sertifikat', { pfx: new Uint8Array([1, 2, 3]), lozinka: 'LAZNA-LOZINKA', pak: 'LAZNI-PAK' })
    .postavi('live-sertifikat', { pfx: new Uint8Array([4, 5, 6]), lozinka: 'LAZNA-LOZINKA-2', pak: 'LAZNI-PAK-2' });
}

export interface Tenant {
  org: string;
  sandboxMesto: string;
  produkcijaMesto: string;
  testKljuc: string;
  liveKljuc: string;
  testKljucId: string;
  liveKljucId: string;
}

/** Nova organizacija sa obveznikom, prostorom, sandbox i produkcijskim prodajnim mestom i ključevima. */
export async function napraviTenanta(db: Db, naziv = 'Test org'): Promise<Tenant> {
  const org = await napraviOrganizaciju(db, `${naziv} ${randomUUID().slice(0, 8)}`);
  const pib = String(100000000 + Math.floor(Math.random() * 899999999));
  const obveznik = await napraviObveznika(db, org, { pib, naziv: 'PRIMER DOO' });
  const prostor = await napraviProstor(db, org, { obveznikId: obveznik, sifra: 'SALON-01', naziv: 'Salon' });
  const sandboxMesto = await napraviProdajnoMesto(db, org, {
    prostorId: prostor,
    sifra: 'K1',
    naziv: 'Kasa 1 (sandbox)',
    okruzenje: 'sandbox',
    pfrUrl: 'https://vsdc.sandbox.suf.purs.gov.rs',
    tajnaRef: 'test-sertifikat',
    jid: 'AB12CD34',
    taxMap: TAX_MAP,
  });
  const produkcijaMesto = await napraviProdajnoMesto(db, org, {
    prostorId: prostor,
    sifra: 'K2',
    naziv: 'Kasa 2 (produkcija)',
    okruzenje: 'production',
    pfrUrl: 'https://vsdc.suf.purs.gov.rs',
    tajnaRef: 'live-sertifikat',
    jid: 'AB12CD34',
    taxMap: TAX_MAP,
  });
  const t = await napraviApiKljuc(db, org, { naziv: 'test', okruzenje: 'test' });
  const l = await napraviApiKljuc(db, org, { naziv: 'live', okruzenje: 'live' });
  return { org, sandboxMesto, produkcijaMesto, testKljuc: t.kljuc, liveKljuc: l.kljuc, testKljucId: t.id, liveKljucId: l.id };
}

export interface PokrenutApi {
  app: INestApplication;
  url: string;
  zatvori(): Promise<void>;
}

/** Lažni .pfx nema sertifikat, pa test zadaje šta bi pisalo u OID-u. */
const urlIzSertifikata = (): string => 'https://vsdc.suf.purs.gov.rs/';

export interface OpcijeApi {
  db: Db;
  http: HttpPort;
  tajne?: SecretStore;
  sat?: Clock;
  config?: Partial<Config>;
}

export async function pokreniApi(o: OpcijeApi): Promise<PokrenutApi> {
  const config = testConfig(o.config);
  const app = await NestFactory.create(
    ApiModule.register({ config, urlIzSertifikata, db: o.db, http: o.http, tajne: o.tajne ?? tajneZaTest(), ...(o.sat ? { sat: o.sat } : {}), log: tihiLog }),
    { logger: false },
  );
  podesiAplikaciju(app, config.serviceVersion);
  await app.listen(0, '127.0.0.1');
  return { app, url: await app.getUrl(), zatvori: () => app.close() };
}

/** Bez `sink` i `webhookTajne` isporuka samo uspeva; uz `webhookTajne` radi pravi webhook primalac. */
export async function pokreniWorker(
  o: OpcijeApi & Pick<ZameneWorkera, 'sink' | 'webhookTajne' | 'dispecer'> & { log?: Logger },
): Promise<{ worker: WorkerService; zatvori(): Promise<void> }> {
  const config = testConfig(o.config);
  const sink = o.sink ?? (o.webhookTajne ? undefined : { dostavi: async (): Promise<void> => undefined });
  const app = await NestFactory.createApplicationContext(
    WorkerModule.register({
      config,
      urlIzSertifikata,
      db: o.db,
      http: o.http,
      tajne: o.tajne ?? tajneZaTest(),
      ...(o.sat ? { sat: o.sat } : {}),
      ...(sink ? { sink } : {}),
      ...(o.webhookTajne ? { webhookTajne: o.webhookTajne } : {}),
      log: o.log ?? tihiLog,
      pocetniObilazak: false,
      dispecer: o.dispecer ?? false,
    }),
    { logger: false },
  );
  return { worker: app.get(WorkerService), zatvori: () => app.close() };
}

export interface Odgovor<T = unknown> {
  status: number;
  telo: T;
  zaglavlja: Headers;
}

export class Klijent {
  constructor(
    readonly url: string,
    readonly kljuc?: string,
  ) {}

  async zovi<T = unknown>(metod: string, putanja: string, telo?: unknown, zaglavlja: Record<string, string> = {}): Promise<Odgovor<T>> {
    const h: Record<string, string> = { ...zaglavlja };
    if (this.kljuc) h.Authorization = `Bearer ${this.kljuc}`;
    if (telo !== undefined && !h['Content-Type']) h['Content-Type'] = 'application/json';
    const r = await fetch(this.url + putanja, {
      method: metod,
      headers: h,
      ...(telo !== undefined ? { body: typeof telo === 'string' ? telo : JSON.stringify(telo) } : {}),
    });
    const tekst = await r.text();
    let parsirano: unknown = tekst;
    try {
      parsirano = tekst ? JSON.parse(tekst) : undefined;
    } catch {
      // ostaje tekst
    }
    return { status: r.status, telo: parsirano as T, zaglavlja: r.headers };
  }

  post<T = unknown>(putanja: string, telo: unknown, idemKljuc?: string, extra: Record<string, string> = {}): Promise<Odgovor<T>> {
    return this.zovi<T>('POST', putanja, telo, { ...(idemKljuc ? { 'Idempotency-Key': idemKljuc } : {}), ...extra });
  }

  get<T = unknown>(putanja: string): Promise<Odgovor<T>> {
    return this.zovi<T>('GET', putanja);
  }
}

export function prodajaTelo(mesto: string, p: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'normal',
    sales_point_id: mesto,
    cashier: 'Jelena Marković',
    items: [
      { name: 'Procuratie con vista 114/8016 kom', quantity: '2', unit_price: '14500.00', tax_category: 'S20' },
      { name: 'Lepak za tapete 1 kg kom', quantity: '1', unit_price: '1200.00', tax_category: 'S20' },
    ],
    payments: [{ method: 'card', amount: '30200.00' }],
    ...p,
  };
}

export const gotovinskaProdaja = (mesto: string, p: Record<string, unknown> = {}): Record<string, unknown> =>
  prodajaTelo(mesto, { payments: [{ method: 'cash', amount: '30200.00' }], ...p });

export const noviKljuc = (): string => `idem-${randomUUID()}`;

/** Klijent baze kao vlasnik šeme ili aplikacija, sa kontekstom organizacije. */
export async function sirovo<T>(url: string, org: string | undefined, posao: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query('BEGIN');
    if (org) await c.query(`SET LOCAL app.organization_id = '${org}'`);
    const r = await posao(c);
    await c.query('ROLLBACK');
    return r;
  } finally {
    await c.end();
  }
}

/** Id zapisa jezgra za javni (UUID) id računa. */
export async function interniId(org: string, javniId: string): Promise<string> {
  const r = await sirovo(OWNER_URL(), org, (c) => c.query<{ id: string }>('SELECT id FROM receipts WHERE public_id = $1', [javniId]));
  const id = r.rows[0]?.id;
  if (!id) throw new Error('nema računa');
  return id;
}

/** Izvršava naredbu koja treba da padne i vraća SQLSTATE (transakcija se poništava). */
export async function sqlstate(url: string, org: string | undefined, sql: string, parametri: unknown[] = []): Promise<string> {
  return sirovo(url, org, async (c) => {
    try {
      await c.query(sql, parametri);
      return 'OK';
    } catch (e) {
      return (e as { code?: string }).code ?? 'NEPOZNATO';
    }
  });
}
