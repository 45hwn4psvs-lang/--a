// Treći i prošireni Opus pregled: delovi koji zavise od baze i API-ja. Sve ide pod ulogom esir_app; PFR je lažni.
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AvansApi, RacunSaKopijomApi } from '../src/api/schemas.js';
import { Db } from '../src/db/db.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import { napraviApiKljuc, zameniSertifikat } from '../src/tenancy/provisioning.js';
import type { WorkerService } from '../src/worker/worker.service.js';
import { FakePfr } from './support/fake-pfr.js';
import {
  APP_URL,
  Klijent,
  OWNER_URL,
  RucniSat,
  interniId,
  napraviTenanta,
  noviKljuc,
  pokreniApi,
  pokreniWorker,
  prodajaTelo,
  sirovo,
  type PokrenutApi,
  type Tenant,
} from './support/helpers.js';

const MIN = 60_000;
const DAN = 24 * 60 * MIN;
/** live_ ključ izdaje samo uz rešenje PU i ESIR broj. */
const PRODUKCIJA = { resenjePU: { broj: '123-45/2027', ibEsir: 'IB-TEST-01', verzija: '1.0.0' }, esirBroj: 'IB-TEST-01/1.0.0' };
type Greska = { error: { code: string; details?: Record<string, never> } };

let db: Db;
let pfr: FakePfr;
let sat: RucniSat;
let api: PokrenutApi;
let worker: WorkerService;
let zatvoriWorker: () => Promise<void>;
let t: Tenant;
let test: Klijent;
let live: Klijent;
const alarmi: string[] = [];

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 20 });
  pfr = new FakePfr();
  sat = new RucniSat();
  api = await pokreniApi({ db, http: pfr, sat, config: PRODUKCIJA });
  const log = {
    info: () => undefined,
    warn: () => undefined,
    error: (_p: string, polja?: Record<string, unknown>) => void (polja?.['alarm'] && alarmi.push(String(polja['alarm']))),
  };
  const w = await pokreniWorker({ db, http: pfr, sat, log });
  worker = w.worker;
  zatvoriWorker = w.zatvori;
  t = await napraviTenanta(db, 'pregled3');
  test = new Klijent(api.url, t.testKljuc);
  live = new Klijent(api.url, t.liveKljuc);
});

afterAll(async () => {
  await zatvoriWorker();
  await api.zatvori();
  await db.zatvori();
});

const brojPostova = (): number => pfr.zahteviPoPutanji('POST', '/api/v3/invoices').length;
const prodaja = (p: Record<string, unknown> = {}) => prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc(), ...p });

/** Račun čiji ishod ostaje nepoznat (PFR ga nije dobio, ali se to ne zna). */
async function nepoznat(k: Klijent, telo: Record<string, unknown>): Promise<RacunSaKopijomApi> {
  pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
  const r = await k.post<RacunSaKopijomApi>('/v1/receipts', telo, noviKljuc());
  pfr.ponasanje = 'ok';
  expect(r.status).toBe(202);
  return r.telo;
}

async function saAdminom<T>(posao: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: OWNER_URL() });
  await c.connect();
  try {
    return await posao(c);
  } finally {
    await c.end();
  }
}

describe('zauzeta prodaja (nalazi 6 i 7)', () => {
  it('prolazno zauzeće: 409 sale_pending_check sa Retry-After i računom koji smeta', async () => {
    const order_ref = noviKljuc();
    pfr.ponasanjeZa = () => 'istek_pre_slanja';
    const prvi = await test.post<RacunSaKopijomApi>('/v1/receipts', prodaja({ order_ref }), noviKljuc());
    pfr.ponasanjeZa = undefined;
    expect([prvi.status, prvi.telo.status]).toEqual([202, 'processing']);
    sat.napred(3 * MIN);
    expect((await test.post(`/v1/receipts/${prvi.telo.id}/cancel`, { reason: 'odustao' }, noviKljuc())).status).toBe(200);
    // Pre nove generacije mora GET po ranijem RequestId-u, a on ne uspeva.
    const posalji = pfr.posalji.bind(pfr);
    pfr.posalji = (z) =>
      z.metod === 'GET' && z.url.includes('/api/v3/invoices/') ? Promise.resolve({ status: 503, zaglavlja: {}, telo: '{}' }) : posalji(z);
    const r = await test.post<Greska>('/v1/receipts', prodaja({ order_ref }), noviKljuc());
    pfr.posalji = posalji;
    expect([r.status, r.telo.error.code]).toEqual([409, 'sale_pending_check']);
    expect(r.zaglavlja.get('retry-after')).toBe('120');
    expect(r.telo.error.details).toMatchObject({ receipt: { receipt_id: prvi.telo.id, status: 'otkazan' } });
  });

  it('isti sadržaj vraća postojeći zapis, drugi sadržaj je trajno sale_already_recorded', async () => {
    const order_ref = noviKljuc();
    pfr.uidNaRacunu = 'TUDJI001';
    const prvi = await nepoznat(test, prodaja({ order_ref }));
    pfr.uidNaRacunu = 'AB12CD34';
    const isti = await test.post<RacunSaKopijomApi>('/v1/receipts', prodaja({ order_ref }), noviKljuc());
    expect([isti.status, isti.telo.id]).toEqual([202, prvi.id]);

    const drugaRoba = await test.post<Greska>('/v1/receipts', prodaja({ order_ref, items: [{ name: 'X kom', quantity: '1', unit_price: '30200.00', tax_category: 'S20' }] }), noviKljuc());
    expect([drugaRoba.status, drugaRoba.telo.error.code]).toEqual([409, 'sale_already_recorded']);
    expect(drugaRoba.telo.error.details).toEqual({ receipt: { receipt_id: prvi.id, status: 'outcome_unknown', invoice_number: null } });
    expect(drugaRoba.zaglavlja.get('retry-after')).toBeNull();
  });

  it('posle storna isti račun traži reissue: true, i pod istim Idempotency-Key', async () => {
    const telo = prodaja();
    const a = (await test.post<RacunSaKopijomApi>('/v1/receipts', telo, noviKljuc())).telo;
    expect((await test.post(`/v1/receipts/${a.id}/storno`, { reason: 'pogrešan' }, noviKljuc())).status).toBe(201);
    const pre = brojPostova();
    const kljuc = noviKljuc();
    const bez = await test.post<Greska>('/v1/receipts', telo, kljuc);
    expect([bez.status, bez.telo.error.code]).toEqual([409, 'sale_already_recorded']);
    expect(brojPostova()).toBe(pre);
    sat.napred(1000);
    const sa = await test.post<RacunSaKopijomApi>('/v1/receipts', { ...telo, reissue: true }, kljuc);
    expect([sa.status, sa.telo.status, sa.telo.id === a.id]).toEqual([201, 'issued', false]);
    expect(brojPostova()).toBe(pre + 1);
  });

  it('dva API procesa, ista porudžbina pod različitim ključevima: jedan račun', async () => {
    const drugi = await pokreniApi({ db, http: pfr, sat });
    try {
      for (let krug = 0; krug < 3; krug++) {
        const telo = prodaja();
        const pre = brojPostova();
        await Promise.all([test, new Klijent(drugi.url, t.testKljuc)].map((k) => k.post('/v1/receipts', telo, noviKljuc())));
        expect(brojPostova()).toBe(pre + 1);
      }
    } finally {
      await drugi.zatvori();
    }
  });
});

describe('predračun, avans i datum uplate (E5, E8)', () => {
  it('drugi predračun-refundacija istog predračuna se odbija', async () => {
    const p = (await test.post<RacunSaKopijomApi>('/v1/receipts', prodaja({ type: 'proforma' }), noviKljuc())).telo;
    const rr = () => test.post<Greska>('/v1/receipts', { type: 'proforma_refund', reference: { original_invoice_number: p.invoice_number }, buyer: { id: '20:AB12345' } }, noviKljuc());
    const pre = brojPostova();
    const [x, y] = await Promise.all([rr(), rr()]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    expect((await rr()).status).toBe(409);
    expect(brojPostova()).toBe(pre + 1);
  });

  it('paid_at u prošlosti samo za wire_transfer, najviše 5 dana', async () => {
    const uplata = (method: string, dana: number) => ({
      sales_point_id: t.sandboxMesto,
      order_ref: noviKljuc(),
      cashier: 'Jelena',
      specification: [{ tax_category: 'S20', amount: '10.00' }],
      payments: [{ method, amount: '10.00' }],
      paid_at: new Date(sat.sad().getTime() - dana * DAN).toISOString(),
    });
    for (const [method, dana] of [['card', 1], ['cash', 1], ['wire_transfer', 6]] as const) {
      const r = await test.post<Greska>('/v1/advances', uplata(method, dana), noviKljuc());
      expect([r.status, r.telo.error.code], `${method} ${dana}`).toEqual([422, 'invalid_paid_at']);
    }
    const ok = await test.post<AvansApi>('/v1/advances', uplata('wire_transfer', 4), noviKljuc());
    expect([ok.status, ok.telo.chain.unresolved_duplicates]).toEqual([201, []]);
  });
});

describe('operatorski ključ (nalaz 8)', () => {
  it('live_ accept/reject traži operatorski ključ; aplikacija ne može da ga naknadno dodeli', async () => {
    const operater = await napraviApiKljuc(db, t.org, { naziv: 'operater', okruzenje: 'live', operater: true });
    const r = await nepoznat(live, prodajaTelo(t.produkcijaMesto, { order_ref: noviKljuc() }));
    const telo = { operator: 'Petar', reason: 'x' };
    const obican = await live.post<Greska>(`/v1/receipts/${r.id}/reject`, telo, noviKljuc());
    expect([obican.status, obican.telo.error.code]).toEqual([403, 'operator_key_required']);
    // Operatorski ključ prolazi proveru prava; dalje važe pravila jezgra (nema šta da se odbaci).
    const sa = await new Klijent(api.url, operater.kljuc).post<Greska>(`/v1/receipts/${r.id}/reject`, telo, noviKljuc());
    expect([sa.status, sa.telo.error.code]).toEqual([409, 'action_not_allowed']);
    await expect(
      db.uOrganizaciji(t.org, (tx) => tx.query('UPDATE api_keys SET operator = true WHERE id = $1', [t.liveKljucId])),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('zamena sertifikata (nalaz 3)', () => {
  it('odbijena dok mesto ima nerazrešene račune (spisak i okidač), posle toga prolazi', async () => {
    const tenant = await napraviTenanta(db, 'zamena');
    const k = new Klijent(api.url, tenant.testKljuc);
    const r = await nepoznat(k, prodajaTelo(tenant.sandboxMesto, { order_ref: noviKljuc() }));
    const o = { organizacija: tenant.org, prodajnoMestoId: tenant.sandboxMesto, tajnaRef: 'novi-sertifikat' };
    await saAdminom(async (c) => {
      await expect(zameniSertifikat(c, o)).rejects.toMatchObject({
        status: 409,
        code: 'unresolved_receipts',
        details: { receipts: [{ receipt_id: r.id, state: 'RECONCILING' }] },
      });
      // Okidač štiti i od direktne izmene.
      await c.query('BEGIN');
      await c.query(`SET LOCAL app.organization_id = '${tenant.org}'`);
      await expect(c.query('UPDATE sales_points SET secret_ref = $2 WHERE id = $1', [tenant.sandboxMesto, 'novi-sertifikat'])).rejects.toMatchObject({ code: 'ES003' });
      await c.query('ROLLBACK');
    });
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(tenant.org);
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(tenant.org);
    expect((await k.get<RacunSaKopijomApi>(`/v1/receipts/${r.id}`)).telo.status).toBe('issued');
    // Izdat posle ponovljenog slanja: zamena čeka i naknadnu proveru od 24 h (pregled 4).
    sat.napred(25 * 60 * MIN);
    await worker.obradiOrganizaciju(tenant.org);
    await saAdminom((c) => zameniSertifikat(c, o));
    const ref = await sirovo(APP_URL(), tenant.org, (c) => c.query<{ secret_ref: string }>('SELECT secret_ref FROM sales_points WHERE id = $1', [tenant.sandboxMesto]));
    expect(ref.rows[0]?.secret_ref).toBe('novi-sertifikat');
  });
});

describe('red posla naknadne provere (nalaz 10)', () => {
  it('kandidat nastaje posle ponovljenog slanja, a zatvara ga faza od 24 h', async () => {
    const tenant = await napraviTenanta(db, 'naknadna');
    const k = new Klijent(api.url, tenant.testKljuc);
    const r = await nepoznat(k, prodajaTelo(tenant.sandboxMesto, { order_ref: noviKljuc() }));
    const id = await interniId(tenant.org, r.id);
    const red = () =>
      db.uOrganizaciji(tenant.org, async (tx) => (await tx.query<{ done_at: Date | null }>('SELECT done_at FROM late_check_pending WHERE receipt_id = $1', [id])).rows);
    for (let i = 0; i < 4; i++) {
      sat.napred(3 * MIN);
      await worker.obradiOrganizaciju(tenant.org);
    }
    expect((await k.get<RacunSaKopijomApi>(`/v1/receipts/${r.id}`)).telo.status).toBe('issued');
    expect(await red()).toEqual([{ done_at: null }]);
    sat.napred(20 * MIN);
    const prvi = await worker.obradiOrganizaciju(tenant.org);
    expect(prvi.naknadno.provereno).toBe(1);
    expect(await red()).toEqual([{ done_at: null }]);
    sat.napred(DAN);
    expect((await worker.obradiOrganizaciju(tenant.org)).naknadno.provereno).toBe(1);
    expect((await red())[0]?.done_at).toBeTruthy();
    expect(await new PgSkladiste(db, tenant.org, 'sandbox').zaNaknadnuProveru(sat.sad())).toEqual([]);
  });
});

describe('podaci bez prodajnog mesta (E6, E7)', () => {
  it('worker alarmira otvoren zapis čije mesto ne postoji', async () => {
    const tenant = await napraviTenanta(db, 'siroce');
    await db.uOrganizaciji(tenant.org, (tx) =>
      tx.query(
        `INSERT INTO receipts (id, organization_id, idem_key, request_id, state, invoice_type, transaction_type, store, channel,
           order_ref, cashier, provider, attempts, version, payload, created_at, updated_at)
         VALUES ('999999999999', $1, 'siroce', 'r', 'NOT_FISCALIZED', 'Normal', 'Sale', 'nema-mesta', 'pos', 'p', 'k', 'emost', 1, 1, '{}', now(), now())`,
        [tenant.org],
      ),
    );
    alarmi.length = 0;
    await worker.obradiOrganizaciju(tenant.org);
    expect(alarmi).toContain('zapis_bez_prodajnog_mesta');
  });

  it('migracija 0009 staje ako neki lanac nema prodajno mesto', async () => {
    const tenant = await napraviTenanta(db, 'lanac-bez-mesta');
    await new PgSkladiste(db, tenant.org).sacuvajLanac({ id: 'l1', porudzbina: 'p1', fiskalnoMestoId: 'nema', dokumenti: [], uvezen: true, razlozi: [] });
    const sql = readFileSync(new URL('../migrations/0009_chain_sales_point.sql', import.meta.url), 'utf8');
    await saAdminom(async (c) => {
      await c.query('BEGIN');
      await expect(c.query(sql)).rejects.toThrow('nema prodajno mesto');
      await c.query('ROLLBACK');
    });
  });
});
