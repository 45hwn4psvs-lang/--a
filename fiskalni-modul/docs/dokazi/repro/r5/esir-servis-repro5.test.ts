// Repro (Opus pregled 5) nad PG16: 0013 i zamena sertifikata. Testovi PROLAZE kad potvrđuju opisano ponašanje.
import { HttpGreska } from '@e-most/fiskalno-jezgro';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { Db } from '../src/db/db.js';
import { zameniSertifikat } from '../src/tenancy/provisioning.js';
import type { WorkerService } from '../src/worker/worker.service.js';
import { FakePfr } from './support/fake-pfr.js';
import { APP_URL, Klijent, OWNER_URL, RucniSat, interniId, napraviTenanta, noviKljuc, pokreniApi, pokreniWorker, prodajaTelo, sirovo, type PokrenutApi } from './support/helpers.js';

const MIN = 60_000;
const SAT = 60 * MIN;
const DAN = 24 * SAT;

let db: Db;
let pfr: FakePfr;
let sat: RucniSat;
let api: PokrenutApi;
let worker: WorkerService;
let zatvoriWorker: () => Promise<void>;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 10 });
  pfr = new FakePfr();
  sat = new RucniSat();
  api = await pokreniApi({ db, http: pfr, sat });
  const w = await pokreniWorker({ db, http: pfr, sat });
  worker = w.worker;
  zatvoriWorker = w.zatvori;
});

afterAll(async () => {
  await zatvoriWorker();
  await api.zatvori();
  await db.zatvori();
});

async function saAdminom<T>(posao: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: OWNER_URL() });
  await c.connect();
  try {
    return await posao(c);
  } finally {
    await c.end();
  }
}

async function pokusajZamene(o: Parameters<typeof zameniSertifikat>[1]): Promise<string> {
  try {
    await saAdminom((c) => zameniSertifikat(c, o));
    return 'OK';
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
}

describe('R5-2 0013: sertifikat istekao posle izdatog računa sa 2 pokušaja → zamena blokirana 7 dana', () => {
  it('jedini izlaz je čekanje; reject ne postoji za FISCALIZED', async () => {
    const t = await napraviTenanta(db, 'r5-istek');
    const k = new Klijent(api.url, t.testKljuc);
    const originalno = pfr.posalji.bind(pfr);
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc() }), noviKljuc());
    pfr.ponasanje = 'ok';
    for (let i = 0; i < 4; i++) {
      sat.napred(3 * MIN);
      await worker.obradiOrganizaciju(t.org);
    }
    expect((await k.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo.status).toBe('issued');
    // Faza 15 min prolazi dok sertifikat još važi.
    sat.napred(20 * MIN);
    await worker.obradiOrganizaciju(t.org);
    // Sertifikat ističe (ili je opozvan): svaki GET pada na TLS-u.
    pfr.posalji = (z) => (z.metod === 'GET' && z.url.includes('/api/v3/invoices/') ? Promise.reject(new HttpGreska('pre_slanja', 'tls', 'certificate expired')) : originalno(z));
    const o = { organizacija: t.org, prodajnoMestoId: t.sandboxMesto, tajnaRef: 'novi-sertifikat' };
    const ishodi: Record<string, string> = {};
    for (const [oznaka, korak] of [['T+1d', 25 * SAT], ['T+3d', 2 * DAN], ['T+6d', 3 * DAN], ['T+6d22h', 22 * SAT], ['T+7d', 2 * SAT]] as const) {
      sat.napred(korak);
      await worker.obradiOrganizaciju(t.org);
      ishodi[oznaka] = await pokusajZamene(o);
    }
    const id = await interniId(t.org, r.telo.id);
    const pending = await sirovo(OWNER_URL(), t.org, (c) => c.query('SELECT resolved_at, done_at FROM late_check_pending WHERE receipt_id = $1', [id]));
    // Operater nema radnju za FISCALIZED (reject traži RECONCILING ili odbijen/otkazan).
    const reject = await k.post<{ error: { code: string } }>(`/v1/receipts/${r.telo.id}/reject`, { operator: 'Petar', reason: 'sertifikat istekao' }, noviKljuc());
    sat.napred(2 * SAT);
    await worker.obradiOrganizaciju(t.org);
    ishodi['T+7d+2h'] = await pokusajZamene(o);
    pfr.posalji = originalno;
    console.log('R5-2', { ishodi, pending: pending.rows, reject: [reject.status, reject.telo.error?.code] });
    expect(ishodi['T+1d']).toBe('unresolved_receipts');
    expect(ishodi['T+6d22h']).toBe('unresolved_receipts');
    expect(ishodi['T+7d+2h']).toBe('OK');
  });
});

describe('R5-2b 0013: reject posle blokade pomera rok naknadne provere (i zamene) za još 7 dana', () => {
  it('resolved_at i updated_at idu na vreme odluke', async () => {
    const t = await napraviTenanta(db, 'r5-reject');
    const k = new Klijent(api.url, t.testKljuc);
    const originalno = pfr.posalji.bind(pfr);
    pfr.posalji = (z) => {
      if (z.url.includes('/api/v3/invoices/')) return Promise.resolve({ status: 403, zaglavlja: {}, telo: '{}' });
      if (z.metod === 'POST') return Promise.resolve({ status: 403, zaglavlja: {}, telo: '{}' });
      return originalno(z);
    };
    const porudzbina = noviKljuc();
    const telo = prodajaTelo(t.sandboxMesto, { order_ref: porudzbina });
    const prvi = await k.post<{ error: { code: string } }>('/v1/receipts', telo, noviKljuc());
    const red = () =>
      sirovo(OWNER_URL(), t.org, (c) =>
        c.query(
          'SELECT p.resolved_at, p.done_at, r.updated_at, r.state FROM late_check_pending p JOIN receipts r ON r.organization_id = p.organization_id AND r.id = p.receipt_id WHERE r.order_ref = $1',
          [porudzbina],
        ),
      );
    const pre = await red();
    sat.napred(25 * SAT);
    const blok = await k.post<{ error: { code: string; details?: { receipt: { receipt_id: string } } } }>('/v1/receipts', telo, noviKljuc());
    const javni = blok.telo.error.details!.receipt.receipt_id;
    const posleBlokade = await red();
    sat.napred(SAT);
    const odl = await k.post(`/v1/receipts/${javni}/reject`, { operator: 'Petar', reason: 'PFR odbija' }, noviKljuc());
    const posle = await red();
    console.log('R5-2b blokada', posleBlokade.rows);
    pfr.posalji = originalno;
    console.log('R5-2b', { prvi: prvi.status, blok: blok.telo.error.code, odl: odl.status, pre: pre.rows, posle: posle.rows });
    expect(blok.telo.error.code).toBe('sale_blocked_needs_operator');
    expect(odl.status).toBe(200);
    expect(new Date(posle.rows[0].resolved_at).getTime()).toBeGreaterThan(new Date(pre.rows[0].resolved_at).getTime() + 25 * SAT);
  });
});

describe('R5-6 brojaciOd koristi indeks i pod RLS-om', () => {
  it('EXPLAIN pod esir_app', async () => {
    const t = await napraviTenanta(db, 'r5-explain');
    const plan = await sirovo(APP_URL(), t.org, async (c) => {
      await c.query('SET LOCAL enable_seqscan = off');
      const r = await c.query(
        `EXPLAIN SELECT id FROM receipts WHERE organization_id = $1 AND state = 'FISCALIZED' AND issued_at >= $2 AND provider = 'emost'
           AND payload->'rezultat'->>'totalCounter' IS NOT NULL`,
        [t.org, new Date(0)],
      );
      return r.rows.map((x: { 'QUERY PLAN': string }) => x['QUERY PLAN']).join('\n');
    });
    console.log('R5-6\n' + plan);
    expect(plan).toMatch(/receipts_issued_idx/);
  });
});
