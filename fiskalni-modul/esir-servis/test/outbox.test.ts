import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { Db } from '../src/db/db.js';
import { PgOutbox } from '../src/ports/pg-outbox.js';
import { napraviOrganizaciju } from '../src/tenancy/provisioning.js';
import { OutboxDispatcher, type PodesavanjeOutboxa } from '../src/worker/outbox-dispatcher.js';
import type { DogadjajZaIsporuku, OutboxSink } from '../src/worker/outbox-sink.js';
import { postaviWebhook } from '../src/worker/webhook-endpoint.js';
import { proveriWebhook, ZAGLAVLJE_POTPISA } from '../src/worker/webhook-potpis.js';
import { WebhookSink, type WebhookTajne } from '../src/worker/webhook-sink.js';
import { FakePfr } from './support/fake-pfr.js';
import { APP_URL, OWNER_URL, RucniSat, pokreniWorker, sirovo, sqlstate, testConfig, tihiLog } from './support/helpers.js';

interface Prijem {
  org: string;
  bodyOrg: string;
  kljuc: string;
  porudzbina: string;
  seq: number;
  potpisOk: boolean;
  status: number;
}

const sat = new RucniSat();
const prijemi: Prijem[] = [];
/** Ponašanje primaoca po organizaciji: status odgovora ili `visi` (ne odgovara). */
const ponasanje = new Map<string, (kljuc: string) => number | 'visi'>();
const uToku = new Map<string, number>();
const najvise = new Map<string, number>();
const tajne: WebhookTajne = { procitaj: async (ref) => `tajna-${ref}` };

let server: Server;
let admin: pg.Client;
let db1: Db;
let db2: Db;
const organizacije: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let telo = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => (telo += d));
    req.on('end', () => {
      const org = (req.url ?? '').slice(1);
      const b = JSON.parse(telo) as { id: string; organization_id: string; data: { porudzbina: string; zapisId: string } };
      uToku.set(org, (uToku.get(org) ?? 0) + 1);
      najvise.set(org, Math.max(najvise.get(org) ?? 0, uToku.get(org) as number));
      const status = ponasanje.get(org)?.(b.id) ?? 200;
      const potpis = String(req.headers[ZAGLAVLJE_POTPISA.toLowerCase()]);
      prijemi.push({
        org, bodyOrg: b.organization_id, kljuc: b.id, porudzbina: b.data.porudzbina, seq: Number(b.data.zapisId),
        potpisOk: proveriWebhook(`tajna-ref-${org}`, telo, potpis, sat.sad()), status: status === 'visi' ? 0 : status,
      });
      if (status === 'visi') return;
      setTimeout(() => {
        uToku.set(org, (uToku.get(org) as number) - 1);
        res.writeHead(status).end();
      }, Math.random() * 8);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  admin = new pg.Client({ connectionString: OWNER_URL() });
  await admin.connect();
  db1 = new Db({ connectionString: APP_URL(), max: 8 });
  db2 = new Db({ connectionString: APP_URL(), max: 8 });
});

afterAll(async () => {
  // Baza je zajednička i ne briše se: adrese ovog testa se gase da ih kasniji dispečeri ne zovu.
  for (const org of organizacije) await postaviWebhook(admin, { organizacija: org, url: adresa(org), tajnaRef: `ref-${org}`, aktivna: false });
  await admin.end();
  await db1.zatvori();
  await db2.zatvori();
  server.closeAllConnections();
  server.close();
});

const adresa = (org: string): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${org}`;

async function organizacija(saAdresom = true): Promise<string> {
  const org = await napraviOrganizaciju(db1, `outbox ${randomUUID().slice(0, 8)}`);
  if (saAdresom) {
    organizacije.push(org);
    await postaviWebhook(admin, { organizacija: org, url: adresa(org), tajnaRef: `ref-${org}` });
  }
  return org;
}

const VRSTE = ['racun.fiskalizovan', 'refundacija.izvrsena', 'storno.izvrsen'] as const;

/** `porudzbina` po `poPorudzbini` događaja, upisano redom, pravim portom (uloga esir_app). */
async function objavi(org: string, porudzbina: number, poPorudzbini = 1): Promise<number> {
  const outbox = new PgOutbox(db1, org);
  for (let p = 0; p < porudzbina; p++) {
    for (let s = 0; s < poPorudzbini; s++) {
      await outbox.objavi({ kljuc: `P${p}-${s}`, vrsta: VRSTE[s % 3] as (typeof VRSTE)[number], zapisId: String(s), porudzbina: `POR-${p}`, stavke: [], razduziZalihe: false });
    }
  }
  return porudzbina * poPorudzbini;
}

const PODESAVANJE: PodesavanjeOutboxa = { ...testConfig().outbox };

const dispecer = (db: Db, p: Partial<PodesavanjeOutboxa> = {}, sink?: OutboxSink): OutboxDispatcher => {
  const podesavanje = { ...PODESAVANJE, ...p };
  return new OutboxDispatcher(db, sink ?? new WebhookSink({ tajne, sat, timeoutMs: podesavanje.rokIsporukeMs, dozvoliHttp: true }), sat, tihiLog, podesavanje);
};

interface RedOutboxa {
  event_key: string;
  attempts: number;
  processed_at: Date | null;
  lease_until: Date | null;
  last_error: string | null;
}
const redovi = async (org: string): Promise<RedOutboxa[]> =>
  (await sirovo(OWNER_URL(), org, (c) => c.query<RedOutboxa>('SELECT event_key, attempts, processed_at, lease_until, last_error FROM outbox ORDER BY id'))).rows;

const uspesni = (org: string): Prijem[] => prijemi.filter((x) => x.org === org && x.status === 200);

function proveriRedosled(org: string): void {
  const poPorudzbini = new Map<string, number[]>();
  for (const x of uspesni(org)) poPorudzbini.set(x.porudzbina, [...(poPorudzbini.get(x.porudzbina) ?? []), x.seq]);
  for (const [p, seq] of poPorudzbini) expect(seq, p).toEqual([...seq].sort((a, b) => a - b));
}

describe('isporuka outbox-a', () => {
  it('dva workera: svaki događaj tačno jednom, redom po porudžbini, svakoj organizaciji samo njeno i njenom tajnom', async () => {
    const orgs = [await organizacija(), await organizacija(), await organizacija()];
    for (const org of orgs) await objavi(org, 30, 3);
    const d1 = dispecer(db1, { grupa: 7 });
    const d2 = dispecer(db2, { grupa: 7 });
    const ishodi = await Promise.all(orgs.flatMap((org) => [d1.isporuciOrganizaciju(org), d2.isporuciOrganizaciju(org)]));
    // Ko je prvi završio nije video događaje koje je tada držao drugi: jedan dodatni prolaz.
    for (const org of orgs) await d1.isporuciOrganizaciju(org);
    await Promise.all([d1.zaustavi(), d2.zaustavi()]);

    expect(ishodi.reduce((s, x) => s + x.neuspesno, 0)).toBe(0);
    for (const org of orgs) {
      const moji = prijemi.filter((x) => x.org === org);
      expect(moji).toHaveLength(90);
      expect(new Set(moji.map((x) => x.kljuc)).size).toBe(90);
      expect(moji.every((x) => x.potpisOk && x.bodyOrg === org)).toBe(true);
      expect(najvise.get(org)).toBeLessThanOrEqual(2 * PODESAVANJE.poAdresi);
      proveriRedosled(org);
      const r = await redovi(org);
      expect(r.every((x) => x.processed_at !== null && x.attempts === 1 && x.lease_until === null)).toBe(true);
    }
  });

  it('neuspeh zadržava kasnije događaje iste porudžbine (ne i ostalih), a ponavljanje ide istim redom', async () => {
    const org = await organizacija();
    await objavi(org, 3, 3);
    let padaj = true;
    ponasanje.set(org, (k) => (padaj && k === 'P0-0' ? 500 : 200));
    const d = dispecer(db1);
    expect(await d.isporuciOrganizaciju(org)).toEqual({ isporuceno: 6, neuspesno: 1 });
    expect(prijemi.filter((x) => x.org === org && x.porudzbina === 'POR-0')).toHaveLength(1);
    const r = await redovi(org);
    expect(r[0]).toMatchObject({ attempts: 1, last_error: 'HTTP 500', processed_at: null, lease_until: null });
    expect(r.slice(1, 3).every((x) => x.attempts === 0 && x.processed_at === null && x.lease_until === null)).toBe(true);
    // Na odlaganju: ni kasniji događaji iste porudžbine se ne preuzimaju.
    expect(await d.isporuciOrganizaciju(org)).toEqual({ isporuceno: 0, neuspesno: 0 });
    padaj = false;
    sat.napred(31_000);
    expect(await d.isporuciOrganizaciju(org)).toEqual({ isporuceno: 3, neuspesno: 0 });
    proveriRedosled(org);
    await d.zaustavi();
  });

  it('adrese jedne organizacije padaju ili vise: druga ne čeka, a prekidač prestaje da ih zove', async () => {
    const pada = await organizacija();
    const visi = await organizacija();
    const zdrava = await organizacija();
    for (const org of [pada, visi, zdrava]) await objavi(org, 60);
    ponasanje.set(pada, () => 500);
    ponasanje.set(visi, () => 'visi');
    const d = dispecer(db1, { konkurentnost: 32, poAdresi: 8, pragPrekidaca: 5, rokIsporukeMs: 1_500 });
    let visiZavrsila = false;
    const lose = Promise.all([d.isporuciOrganizaciju(pada), d.isporuciOrganizaciju(visi).then(() => (visiZavrsila = true))]);
    const ishod = await d.isporuciOrganizaciju(zdrava);
    expect(ishod).toEqual({ isporuceno: 60, neuspesno: 0 });
    expect(visiZavrsila).toBe(false);
    await lose;
    await d.zaustavi();
    for (const org of [pada, visi]) {
      expect(prijemi.filter((x) => x.org === org).length).toBeLessThanOrEqual(5 + 8);
      const r = await redovi(org);
      expect(r).toHaveLength(60);
      expect(r.every((x) => x.processed_at === null && x.lease_until === null)).toBe(true);
    }
    // (Kod adrese koja visi primalac ne vidi kad je zahtev prekinut, pa se istovremenost meri samo ovde.)
    expect(najvise.get(pada)).toBeLessThanOrEqual(8);
    expect((await redovi(visi))[0]?.last_error).toBe('TIMEOUT');
  });

  it('pad workera usred isporuke: posle isteka zakupa drugi preuzima, a zakasneli ishod prvog ne kvari red', async () => {
    const org = await organizacija(false);
    await objavi(org, 2, 2);
    const prekidi: (() => void)[] = [];
    const zaglavljen: OutboxSink = { dostavi: () => new Promise<void>((_u, odbij) => prekidi.push(() => odbij(new Error('kasno')))) };
    const poslato: DogadjajZaIsporuku[] = [];
    const prvi = dispecer(db1, {}, zaglavljen);
    const drugi = dispecer(db2, {}, { dostavi: async (x) => void poslato.push(x) });
    const nikad = prvi.isporuciOrganizaciju(org);
    await vi.waitFor(() => expect(prekidi).toHaveLength(2));

    expect(await drugi.isporuciOrganizaciju(org)).toEqual({ isporuceno: 0, neuspesno: 0 });
    sat.napred(PODESAVANJE.zakupMs + 1);
    expect(await drugi.isporuciOrganizaciju(org)).toEqual({ isporuceno: 4, neuspesno: 0 });
    expect(poslato.findIndex((x) => x.kljuc === 'P0-0')).toBeLessThan(poslato.findIndex((x) => x.kljuc === 'P0-1'));
    expect(poslato.findIndex((x) => x.kljuc === 'P1-0')).toBeLessThan(poslato.findIndex((x) => x.kljuc === 'P1-1'));

    for (const p of prekidi) p();
    await nikad;
    expect((await redovi(org)).every((x) => x.processed_at !== null && x.attempts === 1 && x.last_error === null)).toBe(true);
    await Promise.all([prvi.zaustavi(), drugi.zaustavi()]);
  });

  it('bez adrese događaji čekaju; adresu upisuje samo administrator', async () => {
    const org = await organizacija(false);
    await objavi(org, 2);
    const d = dispecer(db1);
    expect(await d.isporuciOrganizaciju(org)).toEqual({ isporuceno: 0, neuspesno: 0 });
    expect((await redovi(org)).every((x) => x.processed_at === null && x.attempts === 0)).toBe(true);
    await d.zaustavi();
    expect(await sqlstate(APP_URL(), org, `INSERT INTO webhook_endpoints (organization_id, url, secret_ref) VALUES ($1, 'https://x.invalid', 'a')`, [org])).toBe('42501');
    expect(await sqlstate(APP_URL(), org, `UPDATE webhook_endpoints SET url = 'https://x.invalid'`)).toBe('42501');
  });

  it('stalni rad: novi događaj budi worker (LISTEN) bez čekanja na obilazak', async () => {
    const org = await organizacija();
    const w = await pokreniWorker({
      db: db2, http: new FakePfr(), sat, webhookTajne: tajne, dispecer: true,
      config: { outbox: { ...PODESAVANJE, pollMs: 600_000 } },
    });
    try {
      // Prvi događaj pokupi obilazak pri povezivanju ili obaveštenje; posle njega LISTEN sigurno radi.
      await objavi(org, 1);
      await vi.waitFor(() => expect(uspesni(org)).toHaveLength(1), { timeout: 5_000 });
      await new PgOutbox(db1, org).objavi({ kljuc: 'N', vrsta: 'racun.fiskalizovan', zapisId: '0', porudzbina: 'N', stavke: [], razduziZalihe: false });
      await vi.waitFor(() => expect(uspesni(org)).toHaveLength(2), { timeout: 2_000, interval: 5 });
    } finally {
      await w.zatvori();
    }
    expect((await redovi(org)).every((x) => x.processed_at !== null)).toBe(true);
  });
});
