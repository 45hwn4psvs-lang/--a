// Šesti Opus pregled: zatvaranje naknadne provere u bazi (nalaz 5) i 401/403 (nalaz 6) kroz API. PFR je lažni.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db.js';
import type { WorkerService } from '../src/worker/worker.service.js';
import { FakePfr } from './support/fake-pfr.js';
import { APP_URL, Klijent, RucniSat, interniId, napraviTenanta, noviKljuc, pokreniApi, pokreniWorker, prodajaTelo, type PokrenutApi } from './support/helpers.js';

const MIN = 60_000;
const DAN = 24 * 60 * MIN;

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

type G = { error: { code: string; details?: { receipt: { id?: string; receipt_id?: string } } } };

describe('R6-4/R6-5 401/403: nije potpisano, GET posle mirovanja, zatvaranje posle tri „ne postoji“', () => {
  it('nov ključ odmah čeka; posao naknadne provere zatvara se posle trećeg jasnog odgovora', async () => {
    const t = await napraviTenanta(db, 'r6-403');
    const k = new Klijent(api.url, t.testKljuc);
    const telo = prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc() });
    const posalji = pfr.posalji.bind(pfr);
    pfr.posalji = (z) => (z.metod === 'POST' ? Promise.resolve({ status: 403, zaglavlja: {}, telo: '{}' }) : posalji(z));
    let javni: string;
    try {
      const prvi = await k.post<G>('/v1/receipts', telo, noviKljuc());
      expect(prvi.status).toBe(422);
      javni = prvi.telo.error.details!.receipt.id!;
    } finally {
      pfr.posalji = posalji;
    }
    const odmah = await k.post<G>('/v1/receipts', telo, noviKljuc());
    expect([odmah.status, odmah.telo.error.code]).toEqual([409, 'sale_pending_check']);

    const id = await interniId(t.org, javni);
    const zavrseno = () =>
      db.uOrganizaciji(t.org, async (tx) => (await tx.query<{ done_at: Date | null }>('SELECT done_at FROM late_check_pending WHERE receipt_id = $1', [id])).rows[0]?.done_at);
    const getovi = () => pfr.zahtevi.filter((z) => z.metod === 'GET' && z.url.includes('/invoices/')).length;
    sat.napred(16 * MIN);
    await worker.obradiOrganizaciju(t.org);
    sat.napred(DAN);
    await worker.obradiOrganizaciju(t.org);
    expect(await zavrseno()).toBeNull();
    sat.napred(DAN);
    expect((await worker.obradiOrganizaciju(t.org)).naknadno.provereno).toBe(1);
    expect(await zavrseno()).toBeTruthy();
    const pre = getovi();
    sat.napred(3 * DAN);
    await worker.obradiOrganizaciju(t.org);
    expect(getovi()).toBe(pre);
  });
});
