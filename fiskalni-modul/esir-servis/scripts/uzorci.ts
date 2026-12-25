// Uzorci za odobrenje ESIR-a (docs/uzorci-katalog.md, U-01..U-17) izdati na sandbox-u PU KROZ SERVIS (isti API, u procesu).
//   ESIR_IB=… ESIR_VERZIJA=… ESIR_SANDBOX_ENV=… npm run uzorci -- <izlazni folder>
// Potrebno: isto kao za sandbox:smoke (ESIR_EXTRA_CA_FILES, iza proxy-ja NODE_USE_ENV_PROXY=1), lokalni PostgreSQL 16
// (scripts/pg-test-cluster.sh) i `npm run build` u ../jezgro i ../prikaz.
// Za svaki uzorak pravi <U-xx>-80.png i <U-xx>.txt, a zbirno results.json (broj računa, brojač, fajlovi ili greška).
// Svako pokretanje pravi novu organizaciju i izdaje NOVE račune. Tajne se ne ispisuju.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from '@e-most/fiskalno-jezgro';
import { ApiModule } from '../src/api/api.module.js';
import { podesiAplikaciju } from '../src/api/bootstrap.js';
import type { AvansApi, RacunApi, RacunSaKopijomApi, ZatvaranjeApi } from '../src/api/schemas.js';
import type { StatusOdgovor } from '../src/api/status.service.js';
import { ucitajConfig } from '../src/config.js';
import { Db } from '../src/db/db.js';
import { pokreniMigracije } from '../src/db/migrate.js';
import { SANDBOX_PFR_HOST } from '../src/ports/cuvar-pfr-port.js';
import { parsirajEnvFajl } from '../src/ports/file-secret-store.js';
import { JsonLogger } from '../src/ports/json-logger.js';
import { zastitiProces } from '../src/ports/redakcija.js';
import { napraviApiKljuc, napraviObveznika, napraviOrganizaciju, napraviProdajnoMesto, napraviProstor } from '../src/tenancy/provisioning.js';

/** Deo API-ja paketa ../prikaz koji koristimo (učitava se iz njegovog dist-a). */
interface Prikaz {
  otvoriPregledac(): Promise<{ close(): Promise<void> }>;
  prikazi(
    odgovor: { journal: string; verificationUrl: string; invoiceNumber: string; invoiceCounter?: string },
    dodaci: { invoiceType: string; transactionType: string; reklama?: string },
    opcije: { pregledac: unknown },
  ): Promise<{ png80: Uint8Array; txt: string; upozorenja: string[] }>;
}

interface Uzorak {
  invoiceNumber?: string;
  counter?: string;
  type?: string;
  referenceInvoiceNumber?: string | null;
  esirInJournal?: boolean;
  files?: string[];
  warnings?: string[];
  status?: 'N/P';
  error?: unknown;
}

const IDS = Array.from({ length: 17 }, (_, i) => `U-${String(i + 1).padStart(2, '0')}`);
const KUPAC = { id: '10:123456789' };
/** Opciono polje kupca (šifra 30, broj PPO-PDV); samo na Promet Prodaji (R-047). */
const KUPAC_SA_POLJEM = { ...KUPAC, cost_center_id: '30:099999999' };
const KASIR = 'WEB KASA';

function odustani(poruka: string): never {
  process.stderr.write(`uzorci: ${poruka}\n`);
  process.exit(1);
}

function pg(komanda: 'start' | 'env'): string {
  const skripta = fileURLToPath(new URL('./pg-test-cluster.sh', import.meta.url));
  const r = spawnSync('bash', [skripta, komanda], { encoding: 'utf8' });
  if (r.status !== 0) odustani(`PostgreSQL klaster: ${r.stderr}`);
  return r.stdout;
}

/** Pare → "123.45". */
const dinari = (pare: number): string => `${Math.floor(pare / 100)}.${String(pare % 100).padStart(2, '0')}`;

const { ESIR_IB, ESIR_VERZIJA, ESIR_SANDBOX_ENV, ESIR_EXTRA_CA_FILES } = process.env;
if (!ESIR_IB || !ESIR_VERZIJA) odustani('ESIR_IB i ESIR_VERZIJA su obavezni (ESIR broj iz prijave mora biti na svakom uzorku).');
if (!ESIR_SANDBOX_ENV) odustani('ESIR_SANDBOX_ENV nije postavljen.');
const arg = process.argv[2];
if (!arg) odustani('upotreba: npm run uzorci -- <izlazni folder>');
// npm run menja radni folder; relativna putanja se računa od mesta poziva.
const izlaz = resolve(process.env.INIT_CWD ?? process.cwd(), arg);

zastitiProces();
const prikaz = (await import(new URL('../../prikaz/dist/index.js', import.meta.url).href).catch(() =>
  odustani('../prikaz nije izgrađen (npm run build u ../prikaz).'),
)) as Prikaz;
const jid = parsirajEnvFajl(await readFile(ESIR_SANDBOX_ENV, 'utf8')).get('ESIR_SANDBOX_JID');
if (!jid) odustani('ESIR_SANDBOX_JID nije u fajlu sa tajnama.');

pg('start');
const pgEnv = Object.fromEntries([...pg('env').matchAll(/^export (\w+)='(.*)'$/gm)].map((m) => [m[1], m[2]]));
await pokreniMigracije(pgEnv.ESIR_TEST_OWNER_URL as string);
const config = ucitajConfig({
  DATABASE_URL: pgEnv.ESIR_TEST_APP_URL,
  ESIR_IB,
  ESIR_VERZIJA,
  ESIR_SANDBOX_ENV,
  ESIR_EXTRA_CA_FILES,
});
const db = new Db({ connectionString: config.databaseUrl, applicationName: 'esir-uzorci' });
const json = new JsonLogger();
const log: Logger = { info: () => undefined, warn: (p, d) => json.warn(p, d), error: (p, d) => json.error(p, d) };
const app = await NestFactory.create(ApiModule.register({ config, db, log }), { logger: ['error'] });
podesiAplikaciju(app, config.serviceVersion);
await app.listen(0, '127.0.0.1');
const osnova = await app.getUrl();

// Nova organizacija po pokretanju; samo sandbox prodajna mesta i test_ ključ.
const org = await napraviOrganizaciju(db, `Uzorci ${new Date().toISOString()}`);
const obveznik = await napraviObveznika(db, org, { pib: '100000000', naziv: 'UZORCI' });
const prostor = await napraviProstor(db, org, { obveznikId: obveznik, sifra: 'WEB', naziv: 'Internet prodavnica' });
const mesto = (sifra: string, taxMap: Record<string, string>) =>
  napraviProdajnoMesto(db, org, {
    prostorId: prostor,
    sifra,
    naziv: `Uzorci ${sifra}`,
    okruzenje: 'sandbox',
    pfrUrl: `https://${SANDBOX_PFR_HOST}`,
    tajnaRef: 'sandbox',
    jid,
    taxMap,
  });
const { kljuc } = await napraviApiKljuc(db, org, { naziv: 'uzorci', okruzenje: 'test' });
const pokretanje = randomUUID().slice(0, 8);

async function api<T>(metod: 'GET' | 'POST', putanja: string, telo?: unknown, idem?: string): Promise<{ status: number; telo: T }> {
  const r = await fetch(osnova + putanja, {
    method: metod,
    headers: {
      Authorization: `Bearer ${kljuc}`,
      ...(telo !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(idem ? { 'Idempotency-Key': `uzorci-${pokretanje}-${idem}` } : {}),
    },
    ...(telo !== undefined ? { body: JSON.stringify(telo) } : {}),
  });
  return { status: r.status, telo: (await r.json()) as T };
}

// Oznake stopa samo iz PFR statusa, iz trenutno važeće grupe; PIM oznake ovde služe samo kao pet „mesta“ u mapi.
const probno = await mesto('STATUS', {});
const st = await api<StatusOdgovor>('GET', `/v1/status?sales_point_id=${probno}`);
const pfr = st.telo.sales_points?.[0]?.pfr;
if (!pfr?.ok) odustani(`PFR ne odgovara na status: ${pfr?.error ?? JSON.stringify(st.telo)}`);
const sad = new Date().toISOString();
const vazeceOd = pfr.tax_rates.map((s) => s.valid_from).filter((v) => v <= sad).sort().at(-1);
const vazece = pfr.tax_rates.filter((s) => s.valid_from === vazeceOd).sort((a, b) => Number(b.rate_percent) - Number(a.rate_percent));
const pozitivne = vazece.filter((s) => Number(s.rate_percent) > 0).slice(0, 4);
const nulta = vazece.find((s) => Number(s.rate_percent) === 0);
if (pozitivne.length < 4 || !nulta) odustani(`PFR nema pet različitih poreskih oznaka (${vazece.map((s) => s.label).join(', ')}).`);
const [s20, s10, e, oe] = pozitivne.map((s) => s.label) as [string, string, string, string];
const taxMap = { S20: s20, S10: s10, E: e, OE: oe, Z: nulta.label };
const prodajnoMesto = await mesto('K1', taxMap);

await mkdir(izlaz, { recursive: true });
const pregledac = await prikaz.otvoriPregledac();
const rezultati: Record<string, Uzorak> = {};
const racuni: Record<string, RacunApi> = {};

const stavka = (name: string, quantity: string, unit_price: string, tax_category = 'S20', p: Record<string, string> = {}) => ({
  name,
  quantity,
  unit_price,
  tax_category,
  ...p,
});

/** Upisuje uzorak: render iz žurnala PFR-a, ili greška sa kodovima. */
async function uzorak(id: string, r: RacunApi | null | undefined, reklama?: string): Promise<void> {
  if (!r || r.status !== 'issued' || !r.journal || !r.invoice_number || !r.verification_url) {
    rezultati[id] = { error: r ? { status: r.status, reasons: r.reasons } : 'račun nije napravljen' };
    return;
  }
  racuni[id] = r;
  const u: Uzorak = {
    invoiceNumber: r.invoice_number,
    ...(r.counter ? { counter: r.counter } : {}),
    type: `${r.fiscal_type} ${r.transaction}`,
    referenceInvoiceNumber: r.reference_invoice_number,
    esirInJournal: r.journal.includes(`${ESIR_IB}/${ESIR_VERZIJA}`),
  };
  rezultati[id] = u;
  try {
    const p = await prikaz.prikazi(
      { journal: r.journal, verificationUrl: r.verification_url, invoiceNumber: r.invoice_number, ...(r.counter ? { invoiceCounter: r.counter } : {}) },
      { invoiceType: r.fiscal_type, transactionType: r.transaction === 'sale' ? 'Sale' : 'Refund', ...(reklama ? { reklama } : {}) },
      { pregledac },
    );
    u.files = [`${id}-80.png`, `${id}.txt`];
    await writeFile(join(izlaz, `${id}-80.png`), p.png80);
    await writeFile(join(izlaz, `${id}.txt`), p.txt);
    if (p.upozorenja.length) u.warnings = p.upozorenja;
  } catch (greska) {
    u.error = `prikaz: ${greska instanceof Error ? greska.message : String(greska)}`;
  }
}

type Greska = { error?: { code?: string; message?: string; details?: { receipt?: RacunApi } } };

/** POST koji izdaje; kod neuspeha upisuje odgovor servisa (sa razlozima i kodovima PFR-a) pod svaki od `ids`. */
async function izdaj<T>(ids: string[], putanja: string, telo: unknown): Promise<T | undefined> {
  const r = await api<T & Greska>('POST', putanja, telo, ids.join('+'));
  if (r.status === 200 || r.status === 201) return r.telo;
  const g = r.telo.error;
  const greska = g
    ? { http: r.status, code: g.code, message: g.message, ...(g.details?.receipt ? { reasons: g.details.receipt.reasons } : { details: g.details }) }
    : { http: r.status, body: r.telo };
  for (const id of ids) rezultati[id] = { error: greska };
  process.stderr.write(`${ids.join(', ')}: ${JSON.stringify(greska)}\n`);
  return undefined;
}

const bezOriginala = (id: string, original: string): void => {
  rezultati[id] = { error: `nije pokušano: ${original} nije izdat` };
};

async function prodaja(id: string, type: 'normal' | 'proforma' | 'training', p: Record<string, unknown>, reklama?: string): Promise<void> {
  const r = await izdaj<RacunSaKopijomApi>([id], '/v1/receipts', {
    type,
    sales_point_id: prodajnoMesto,
    order_ref: `UZ-${pokretanje}-${id}`,
    channel: 'web',
    cashier: KASIR,
    ...p,
  });
  if (r) await uzorak(id, r, reklama);
}

const jedna = (iznos: string, method = 'card') => ({
  items: [stavka('Tapeta Procuratie 114/8016 kom', '1', iznos)],
  payments: [{ method, amount: iznos }],
});

try {
  // U-01: Promet Prodaja sa ID kupca i opcionim poljem; gotovina, da refundacija (U-03) dobije i Kopiju Refundaciju (U-06).
  await prodaja('U-01', 'normal', { ...jedna('14500.00', 'cash'), buyer: KUPAC_SA_POLJEM });

  // U-02: 5 oznaka, decimale (0,333 × 99,99 = 33,29667 → 33,30; 1,5 × 33,33 = 49,995 → 50,00), GTIN, svi načini plaćanja, kusur.
  const ostalo = ['card', 'check', 'wire_transfer', 'voucher', 'mobile_money', 'other'].map((method) => ({ method, amount: '100.00' }));
  const ukupno = 3330 + 5000 + 120000 + 25989 + 100000; // pare
  await prodaja('U-02', 'normal', {
    items: [
      stavka('Traka bordura m', '0.333', '99.99', 'S20'),
      stavka('Lepak za bordure kg', '1.5', '33.33', 'S10'),
      stavka('Lepak za tapete 1 kg kom', '1', '1200.00', 'Z', { gtin: '8600000000011', exemption_reason: 'Test nulte stope' }),
      stavka('Valjak za tapete kom', '2.999', '86.66', 'E', { exemption_reason: 'Test oslobođenja' }),
      stavka('Katalog uzoraka kom', '1', '1000.00', 'OE'),
    ],
    payments: [...ostalo, { method: 'cash', amount: dinari(ukupno - 60000 + 5000), change: '50.00' }],
  });

  // U-04, U-05: kopije Prometa (sa i bez ID kupca).
  for (const [id, original] of [['U-04', 'U-01'], ['U-05', 'U-02']] as const) {
    const o = racuni[original];
    if (!o) {
      bezOriginala(id, original);
      continue;
    }
    const k = await izdaj<RacunSaKopijomApi>([id], `/v1/receipts/${o.id}/copy`, {});
    if (k) await uzorak(id, k);
  }

  // U-03 + U-06: Promet Refundacija U-01; uz gotovinu servis sam izdaje Kopiju Refundaciju (referenca na PR).
  if (racuni['U-01']) {
    const r = await izdaj<RacunSaKopijomApi>(['U-03', 'U-06'], '/v1/receipts', {
      type: 'refund',
      reference: { original_invoice_number: racuni['U-01'].invoice_number },
      buyer: KUPAC,
      cashier: KASIR,
    });
    if (r) {
      await uzorak('U-03', r);
      await uzorak('U-06', r.copy);
    }
  } else {
    bezOriginala('U-03', 'U-01');
    bezOriginala('U-06', 'U-01');
  }

  // U-07..U-09: predračun sa i bez ID kupca, refundacija predračuna.
  await prodaja('U-07', 'proforma', { ...jedna('2400.00'), buyer: KUPAC });
  await prodaja('U-08', 'proforma', jedna('2400.00'));
  // U-10..U-12: obuka.
  await prodaja('U-10', 'training', { ...jedna('1200.00'), buyer: KUPAC });
  await prodaja('U-11', 'training', jedna('1200.00'));
  for (const [id, original, type] of [['U-09', 'U-07', 'proforma_refund'], ['U-12', 'U-10', 'training_refund']] as const) {
    const o = racuni[original];
    if (!o) {
      bezOriginala(id, original);
      continue;
    }
    const r = await izdaj<RacunSaKopijomApi>([id], '/v1/receipts', {
      type,
      reference: { original_invoice_number: o.invoice_number },
      buyer: KUPAC,
      cashier: KASIR,
    });
    if (r) await uzorak(id, r);
  }

  // Avansi. Reklama (R-069) nije deo zahteva PFR-u: dodaje je prikaz ispod žurnala.
  const uplata = (iznos: string) => ({
    cashier: KASIR,
    channel: 'web',
    specification: [{ tax_category: 'S20', amount: iznos }],
    payments: [{ method: 'wire_transfer', amount: iznos }],
  });
  const avans = async (id: string, iznos: string, p: Record<string, unknown>): Promise<AvansApi | undefined> => {
    const r = await izdaj<AvansApi>([id], '/v1/advances', {
      ...uplata(iznos),
      sales_point_id: prodajnoMesto,
      order_ref: `UZ-${pokretanje}-${id}`,
      ...p,
    });
    if (r) await uzorak(id, r, 'Аванс за: Tapeta Procuratie 114/8016, 2 ком');
    return r;
  };

  const ap = await avans('U-13', '10000.00', { buyer: KUPAC, order_total: '29000.00' });
  await avans('U-14', '3000.00', {});
  // U-15: uplata primljena dan ranije (ESIR vreme, R-057).
  await avans('U-15', '5000.00', { buyer: KUPAC, paid_at: new Date(Date.now() - 26 * 60 * 60_000).toISOString() });

  // U-16 + U-17: zatvaranje U-13 (AP → AR → PP).
  const poslednjiAp = racuni['U-13'];
  if (ap && poslednjiAp) {
    const z = await izdaj<ZatvaranjeApi>(['U-16', 'U-17'], `/v1/advances/${ap.chain.id}/close`, {
      cashier: KASIR,
      channel: 'web',
      items: [stavka('Tapeta Procuratie 114/8016 kom', '2', '14500.00')],
      payments: [{ method: 'wire_transfer', amount: '29000.00' }],
      buyer: KUPAC_SA_POLJEM,
    });
    if (z) {
      await uzorak('U-16', z.advance_refund, `Аванс рачун: ${poslednjiAp.invoice_number}`);
      const datum = new Date(poslednjiAp.issued_at as string).toLocaleDateString('sr-RS', { timeZone: 'Europe/Belgrade' });
      await uzorak('U-17', z.final_receipt, `Последњи аванс рачун: ${poslednjiAp.invoice_number} од ${datum}`);
    }
  } else {
    bezOriginala('U-16', 'U-13');
    bezOriginala('U-17', 'U-13');
  }
} finally {
  await pregledac.close();
  const sortirano = Object.fromEntries(IDS.map((id) => [id, rezultati[id] ?? { error: 'nije pokušano' }]));
  sortirano['U-18'] = { status: 'N/P' };
  await writeFile(
    join(izlaz, 'results.json'),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), esirNumber: `${ESIR_IB}/${ESIR_VERZIJA}`, taxLabels: taxMap, samples: sortirano }, null, 2)}\n`,
  );
  await app.close();
  await db.zatvori();
  for (const [id, u] of Object.entries(sortirano)) {
    process.stdout.write(`${id}\t${u.status ?? u.invoiceNumber ?? '-'}\t${u.counter ?? ''}${u.error ? `\tGREŠKA ${JSON.stringify(u.error)}` : ''}\n`);
  }
  if (Object.values(sortirano).some((u) => u.error)) process.exitCode = 1;
}
