// Repro za pregled 710c0ad..8d24195 (Opus pregled 7). Testovi PROLAZE kad potvrđuju opisano ponašanje (nalaz).
import { randomUUID } from 'node:crypto';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { Db } from '../src/db/db.js';
import { PgOutbox } from '../src/ports/pg-outbox.js';
import { napraviOrganizaciju } from '../src/tenancy/provisioning.js';
import { OutboxDispatcher, type PodesavanjeOutboxa } from '../src/worker/outbox-dispatcher.js';
import { postaviWebhook } from '../src/worker/webhook-endpoint.js';
import { proveriWebhook, ZAGLAVLJE_POTPISA } from '../src/worker/webhook-potpis.js';
import { FileWebhookTajne, WebhookSink, type WebhookTajne } from '../src/worker/webhook-sink.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import type { WorkerService } from '../src/worker/worker.service.js';
import { FakePfr } from './support/fake-pfr.js';
import {
  APP_URL, Klijent, OWNER_URL, RucniSat, napraviTenanta, noviKljuc, pokreniApi, pokreniWorker, prodajaTelo, sirovo, testConfig, tihiLog,
  type PokrenutApi,
} from './support/helpers.js';

interface Prijem {
  org: string;
  kljuc: string;
  vrsta: string;
  porudzbina: string;
  status: number;
  potpis: string;
  telo: string;
}

const sat = new RucniSat();
const prijemi: Prijem[] = [];
/** Strog primalac: refundaciju/storno porudžbine čiju prodaju nije video odbija sa 409 (kao ERP sa FK na prodaju). */
const videneProdaje = new Set<string>();
let server: Server;
let admin: pg.Client;
let db: Db;
let db2: Db;
let pfr: FakePfr;
let api: PokrenutApi;
let worker: WorkerService;
let zatvoriWorker: () => Promise<void>;
const tajne: WebhookTajne = { procitaj: async (ref) => `tajna-${ref}` };
const adrese: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let telo = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => (telo += d));
    req.on('end', () => {
      const org = (req.url ?? '').split('/')[2] ?? '';
      const b = JSON.parse(telo) as { id: string; type: string; data: { porudzbina: string } };
      let status = 200;
      if ((req.url ?? '').startsWith('/strog/')) {
        if (b.type === 'racun.fiskalizovan') videneProdaje.add(`${org}:${b.data.porudzbina}`);
        else if ((b.type === 'refundacija.izvrsena' || b.type === 'storno.izvrsen') && !videneProdaje.has(`${org}:${b.data.porudzbina}`)) status = 409;
      }
      prijemi.push({ org, kljuc: b.id, vrsta: b.type, porudzbina: b.data.porudzbina, status, potpis: String(req.headers[ZAGLAVLJE_POTPISA.toLowerCase()]), telo });
      res.writeHead(status).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  admin = new pg.Client({ connectionString: OWNER_URL() });
  await admin.connect();
  db = new Db({ connectionString: APP_URL(), max: 10 });
  db2 = new Db({ connectionString: APP_URL(), max: 4 });
  pfr = new FakePfr();
  api = await pokreniApi({ db, http: pfr, sat });
  const w = await pokreniWorker({ db, http: pfr, sat, webhookTajne: tajne });
  worker = w.worker;
  zatvoriWorker = w.zatvori;
});

afterAll(async () => {
  for (const org of adrese) await postaviWebhook(admin, { organizacija: org, url: 'https://x.invalid/', tajnaRef: `r7-${org}`, aktivna: false }).catch(() => undefined);
  await admin.query('DROP TRIGGER IF EXISTS r7_pad_outbox ON outbox').catch(() => undefined);
  await admin.end();
  await zatvoriWorker();
  await api.zatvori();
  await db.zatvori();
  await db2.zatvori();
  server.closeAllConnections();
  server.close();
});

const port = (): number => (server.address() as AddressInfo).port;
const PODESAVANJE: PodesavanjeOutboxa = { ...testConfig().outbox };

describe('R7-1 sale event posle refund event-a (oporavak), pa trajni zastoj kod strogog primaoca', () => {
  it('objava prodaje padne jednom → refund → worker: primalac prvo dobija refund; prodaja nikad ne stiže', async () => {
    const t = await napraviTenanta(db, 'r7-red');
    adrese.push(t.org);
    await postaviWebhook(admin, { organizacija: t.org, url: `http://127.0.0.1:${port()}/strog/${t.org}`, tajnaRef: `r7-${t.org}` });
    // Jedan neuspeo INSERT u outbox za racun.fiskalizovan ove organizacije (prolazna greška baze ili pad procesa).
    await admin.query('DROP SEQUENCE IF EXISTS r7_seq CASCADE');
    await admin.query('CREATE SEQUENCE r7_seq');
    await admin.query('GRANT USAGE ON SEQUENCE r7_seq TO esir_app');
    await admin.query(`CREATE OR REPLACE FUNCTION r7_pad_outbox() RETURNS trigger LANGUAGE plpgsql AS $f$
      BEGIN
        IF NEW.kind = 'racun.fiskalizovan' AND NEW.organization_id = '${t.org}'::uuid AND nextval('r7_seq') = 1 THEN
          RAISE EXCEPTION 'r7: simuliran pad upisa u outbox';
        END IF;
        RETURN NEW;
      END $f$`);
    await admin.query('DROP TRIGGER IF EXISTS r7_pad_outbox ON outbox');
    await admin.query('CREATE TRIGGER r7_pad_outbox BEFORE INSERT ON outbox FOR EACH ROW EXECUTE FUNCTION r7_pad_outbox()');

    const k = new Klijent(api.url, t.testKljuc);
    const prodaja = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { order_ref: 'R7-ORD-1' }), noviKljuc());
    expect([prodaja.status, prodaja.telo.status]).toEqual([201, 'issued']);
    const refund = await k.post<RacunSaKopijomApi>(
      '/v1/receipts',
      { type: 'refund', reference: { original_invoice_number: prodaja.telo.invoice_number }, buyer: { id: '10:123456789' } },
      noviKljuc(),
    );
    expect([refund.status, refund.telo.status]).toEqual([201, 'issued']);
    await admin.query('DROP TRIGGER r7_pad_outbox ON outbox');

    const red = async () =>
      (await sirovo(OWNER_URL(), t.org, (c) => c.query<{ id: string; kind: string; attempts: number; processed_at: Date | null; last_error: string | null }>(
        'SELECT id, kind, attempts, processed_at, last_error FROM outbox ORDER BY id'))).rows;
    // Worker: oporavak (dopuna nedovršenih) + isporuka.
    await worker.obradiOrganizaciju(t.org);
    const posle1 = await red();
    for (let i = 0; i < 8; i++) {
      sat.napred(61 * 60_000);
      await worker.obradiOrganizaciju(t.org);
    }
    const kraj = await red();
    const moji = prijemi.filter((x) => x.org === t.org).map((x) => `${x.vrsta}:${x.status}`);
    console.log('R7-1', { outbox1: posle1.map((x) => x.kind), kraj: kraj.map((x) => [x.kind, x.attempts, x.processed_at !== null, x.last_error]), primalac: moji });
    expect(posle1.filter((x) => x.kind !== 'racun.greska').map((x) => x.kind)).toEqual(['refundacija.izvrsena', 'racun.fiskalizovan']);
    expect(moji[0]).toBe('refundacija.izvrsena:409');
    // Prodaja čeka iza refundacije koja nikad neće proći: nema max pokušaja ni dead-letter-a.
    expect(moji.some((x) => x.startsWith('racun.fiskalizovan'))).toBe(false);
    expect(kraj.find((x) => x.kind === 'racun.fiskalizovan')?.attempts).toBe(0);
    expect(kraj.find((x) => x.kind === 'refundacija.izvrsena')?.attempts).toBeGreaterThanOrEqual(8);
  });
});

describe('R7-2 SKIP LOCKED preskače zaključan raniji događaj, a NOT EXISTS ga ne vidi kao prepreku', () => {
  it('istekao zakup A + A-ov zakasneli upis neuspeha drži red E1 → B uzima i isporučuje E2 pre E1', async () => {
    const org = await napraviOrganizaciju(db, `r7-skip ${randomUUID().slice(0, 8)}`);
    adrese.push(org);
    await postaviWebhook(admin, { organizacija: org, url: `http://127.0.0.1:${port()}/blag/${org}`, tajnaRef: `r7-${org}` });
    const outbox = new PgOutbox(db, org);
    for (const s of [0, 1]) await outbox.objavi({ kljuc: `E${s + 1}`, vrsta: s ? 'refundacija.izvrsena' : 'racun.fiskalizovan', zapisId: String(s), porudzbina: 'P', stavke: [], razduziZalihe: false });
    // Worker A je zakupio oba (zakup istekao), isporuka E1 pala, i A upravo upisuje neuspeh za E1 (ista naredba kao
    // OutboxDispatcher.upisi, transakcija još otvorena).
    const zakupA = randomUUID();
    await sirovo(OWNER_URL(), org, async (c) => {
      await c.query('UPDATE outbox SET lease_token = $1, lease_until = $2', [zakupA, new Date(sat.sad().getTime() - 1_000)]);
      await c.query('COMMIT');
    });
    const a = new pg.Client({ connectionString: APP_URL() });
    await a.connect();
    await a.query('BEGIN');
    await a.query(`SET LOCAL app.organization_id = '${org}'`);
    await a.query(
      `UPDATE outbox o SET attempts = o.attempts + 1, available_at = f.kad, last_error = f.greska, lease_token = NULL, lease_until = NULL
         FROM unnest($1::bigint[], $2::timestamptz[], $3::text[], $4::uuid[]) AS f(id, kad, greska, zakup)
        WHERE o.id = f.id AND o.lease_token = f.zakup AND o.processed_at IS NULL`,
      [[(await sirovo(OWNER_URL(), org, (c) => c.query<{ id: string }>(`SELECT id FROM outbox WHERE event_key = 'E1'`))).rows[0]!.id], [new Date(sat.sad().getTime() + 30_000)], ['HTTP 500'], [zakupA]],
    );
    // Worker B (drugi proces) u tom trenutku preuzima.
    const b = new OutboxDispatcher(db2, new WebhookSink({ tajne, sat, timeoutMs: 2_000, dozvoliHttp: true }), sat, tihiLog, PODESAVANJE);
    const ishodB = await b.isporuciOrganizaciju(org);
    await a.query('COMMIT');
    await a.end();
    sat.napred(31_000);
    await b.isporuciOrganizaciju(org);
    await b.zaustavi();
    const moji = prijemi.filter((x) => x.org === org).map((x) => x.kljuc);
    console.log('R7-2', { ishodB, primalac: moji });
    expect(moji).toEqual(['E2', 'E1']);
  });
});

describe('R7-3 secret_ref: UNIQUE je osetljiv na velika slova i crtice, a ime promenljive nije', () => {
  it('dve organizacije, refs „acme-1“ i „ACME_1“: obe prolaze UNIQUE, a potpisuju se ISTOM tajnom', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'r7-'));
    const fajl = path.join(dir, 'webhook.env');
    writeFileSync(fajl, 'ESIR_WEBHOOK_ACME_1_SECRET=tajna-organizacije-A\n');
    const orgA = await napraviOrganizaciju(db, `r7-a ${randomUUID().slice(0, 8)}`);
    const orgB = await napraviOrganizaciju(db, `r7-b ${randomUUID().slice(0, 8)}`);
    adrese.push(orgA, orgB);
    const refA = `acme-1`;
    const refB = `ACME_1`;
    await postaviWebhook(admin, { organizacija: orgA, url: `http://127.0.0.1:${port()}/blag/${orgA}`, tajnaRef: refA });
    await postaviWebhook(admin, { organizacija: orgB, url: `http://127.0.0.1:${port()}/blag/${orgB}`, tajnaRef: refB });
    const t = new FileWebhookTajne(fajl);
    expect(await t.procitaj(refA)).toBe('tajna-organizacije-A');
    expect(await t.procitaj(refB)).toBe('tajna-organizacije-A');
    await new PgOutbox(db, orgB).objavi({ kljuc: 'B1', vrsta: 'racun.fiskalizovan', zapisId: '1', porudzbina: 'PB', stavke: [], razduziZalihe: false });
    const d = new OutboxDispatcher(db, new WebhookSink({ tajne: t, sat, timeoutMs: 2_000, dozvoliHttp: true }), sat, tihiLog, PODESAVANJE);
    await d.isporuciOrganizaciju(orgB);
    await d.zaustavi();
    const p = prijemi.find((x) => x.org === orgB && x.kljuc === 'B1')!;
    // Događaj organizacije B prolazi proveru tajnom organizacije A.
    expect(proveriWebhook('tajna-organizacije-A', p.telo, p.potpis, sat.sad())).toBe(true);
  });

  it('CHECK na url propušta interne adrese (nema allowlist-e ni zabrane privatnih IP)', async () => {
    const org = await napraviOrganizaciju(db, `r7-ssrf ${randomUUID().slice(0, 8)}`);
    adrese.push(org);
    for (const url of ['https://169.254.169.254/latest/api/token', 'https://127.0.0.1:5432/', 'https://10.0.0.1/', 'https://localhost/', 'https://[::1]/']) {
      await postaviWebhook(admin, { organizacija: org, url, tajnaRef: `r7-${org}` });
    }
  });
});

describe('R7-4 organizacija bez adrese: worker je obilazi u svakom krugu, zauvek', () => {
  it('esir_orgs_with_work vraća organizaciju čiji događaji ne mogu da se isporuče', async () => {
    const org = await napraviOrganizaciju(db, `r7-bez ${randomUUID().slice(0, 8)}`);
    await new PgOutbox(db, org).objavi({ kljuc: 'X1', vrsta: 'racun.fiskalizovan', zapisId: '1', porudzbina: 'PX', stavke: [], razduziZalihe: false });
    const r = await db.bezOrganizacije<{ esir_orgs_with_work: string }>('SELECT esir_orgs_with_work($1)', [new Date(sat.sad().getTime() + 365 * 86_400_000)]);
    const o = await db.bezOrganizacije<{ esir_outbox_orgs: string }>('SELECT esir_outbox_orgs($1, true)', [sat.sad()]);
    expect(r.map((x) => x.esir_orgs_with_work)).toContain(org);
    expect(o.map((x) => x.esir_outbox_orgs)).not.toContain(org);
  });
});

describe('R7-5 NOTIFY: svaka uloga sa CONNECT može da budi dispečera za proizvoljan uuid', () => {
  it('lažna obaveštenja rastu mapu organizacija i pokreću preuzimanje', async () => {
    const d = new OutboxDispatcher(db2, { zahtevaCilj: true, dostavi: async () => undefined }, sat, tihiLog, { ...PODESAVANJE, pollMs: 600_000 });
    d.pokreni();
    await new Promise((r) => setTimeout(r, 300));
    const pre = (d as unknown as { organizacije: Map<string, unknown> }).organizacije.size;
    const c = new pg.Client({ connectionString: APP_URL() });
    await c.connect();
    for (let i = 0; i < 200; i++) await c.query(`SELECT pg_notify('esir_outbox', $1)`, [randomUUID()]);
    await c.end();
    await new Promise((r) => setTimeout(r, 500));
    const posle = (d as unknown as { organizacije: Map<string, unknown> }).organizacije.size;
    await d.zaustavi();
    console.log('R7-5', { pre, posle });
    expect(posle - pre).toBe(200);
  });
});
