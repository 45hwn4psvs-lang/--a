// Peti Opus pregled: delovi koji zavise od baze i API-ja (repro testovi okrenuti na ispravno ponašanje). PFR je lažni.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { Db } from '../src/db/db.js';
import { zameniSertifikat } from '../src/tenancy/provisioning.js';
import type { WorkerService } from '../src/worker/worker.service.js';
import { FakePfr } from './support/fake-pfr.js';
import {
  APP_URL,
  Klijent,
  OWNER_URL,
  RucniSat,
  napraviTenanta,
  noviKljuc,
  pokreniApi,
  pokreniWorker,
  prodajaTelo,
  sirovo,
  type PokrenutApi,
} from './support/helpers.js';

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

type G = { error: { code: string } };

describe('R5-2 zamena sertifikata ne čeka naknadne provere', () => {
  it('odmah posle izdatog računa sa dva pokušaja; provera ide starim sertifikatom', async () => {
    const t = await napraviTenanta(db, 'r5-zamena');
    const k = new Klijent(api.url, t.testKljuc);
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc() }), noviKljuc());
    pfr.ponasanje = 'ok';
    for (let i = 0; i < 4; i++) {
      sat.napred(3 * MIN);
      await worker.obradiOrganizaciju(t.org);
    }
    expect((await k.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo.status).toBe('issued');
    await saAdminom((c) => zameniSertifikat(c, { organizacija: t.org, prodajnoMestoId: t.sandboxMesto, tajnaRef: 'live-sertifikat' }));
    const pre = pfr.zahtevi.length;
    sat.napred(25 * SAT);
    await worker.obradiOrganizaciju(t.org);
    const get = pfr.zahtevi.slice(pre).filter((z) => z.metod === 'GET' && z.url.includes('/invoices/'));
    expect(get).toHaveLength(2);
    expect(get.map((z) => z.tls?.lozinka)).toEqual(['LAZNA-LOZINKA', 'LAZNA-LOZINKA']);
  });
});

describe('R5-1 odluke operatera kroz API i dnevna provera u bazi', () => {
  /** Slanje sa izgubljenim odgovorom (potpisan), a GET po računu ne radi. */
  async function nepoznat(naziv: string) {
    const t = await napraviTenanta(db, naziv);
    const k = new Klijent(api.url, t.testKljuc);
    pfr.ponasanje = 'istek_posle_slanja_stiglo';
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc() }), noviKljuc());
    pfr.ponasanje = 'ok';
    expect(r.telo.status).toBe('outcome_unknown');
    return { t, k, id: r.telo.id };
  }

  async function bezGeta<T>(posao: () => Promise<T>): Promise<T> {
    const posalji = pfr.posalji.bind(pfr);
    pfr.posalji = (z) => (z.metod === 'GET' && z.url.includes('/invoices/') ? Promise.resolve({ status: 500, zaglavlja: {}, telo: '{}' }) : posalji(z));
    try {
      return await posao();
    } finally {
      pfr.posalji = posalji;
    }
  }

  it('reject traži potvrdu sa dokazom; posle 10 dana provera i dalje radi i nalaz traži storno', async () => {
    const { t, k, id } = await nepoznat('r5-reject');
    sat.napred(25 * SAT);
    const telo = { operator: 'Petar', reason: 'PFR ne odgovara' };
    const potvrda = { confirmed: true, evidence: 'Portal PU 26.12: nema računa za ovaj iznos' };
    await bezGeta(async () => {
      const bez = await k.post<G>(`/v1/receipts/${id}/reject`, telo, noviKljuc());
      expect([bez.status, bez.telo.error.code]).toEqual([409, 'action_not_allowed']);
      const sa = await k.post<RacunSaKopijomApi>(`/v1/receipts/${id}/reject`, { ...telo, not_at_tax_authority: potvrda }, noviKljuc());
      expect([sa.status, sa.telo.operator_decision?.evidence]).toEqual([200, potvrda.evidence]);
      for (let dan = 0; dan < 10; dan++) {
        sat.napred(DAN + MIN);
        await worker.obradiOrganizaciju(t.org);
      }
    });
    sat.napred(DAN + MIN);
    await worker.obradiOrganizaciju(t.org);
    const z = (await k.get<RacunSaKopijomApi>(`/v1/receipts/${id}`)).telo;
    expect(z.status).toBe('issued');
    expect(z.reasons.map((x) => x.code)).toContain('potreban_storno');
  });

  it('accept sa brojem i vremenom sa portala PU', async () => {
    const { k, id } = await nepoznat('r5-accept');
    sat.napred(5 * MIN);
    await bezGeta(async () => {
      const telo = { operator: 'Petar', reason: 'Nađen na portalu', invoice_number: 'AB12CD34-AB12CD34-777', issued_at: sat.sad().toISOString() };
      const r = await k.post<RacunSaKopijomApi>(`/v1/receipts/${id}/accept`, telo, noviKljuc());
      expect([r.status, r.telo.status, r.telo.invoice_number, r.telo.journal]).toEqual([200, 'issued', 'AB12CD34-AB12CD34-777', null]);
    });
  });
});

describe('R5-6 čekaoci na istu bravu ne troše konekcije', () => {
  it('vrela porudžbina sa pool-om od 2 ne blokira drugu', async () => {
    const d = new Db({ connectionString: APP_URL(), max: 2, lockTimeoutMs: 3000, connectTimeoutMs: 300 });
    let pusti = (): void => undefined;
    const drzi = new Promise<void>((r) => (pusti = r));
    const redosled: number[] = [];
    const vrela = [0, 1, 2, 3, 4].map((i) =>
      d.podBravom('r5-vrela', async () => {
        redosled.push(i);
        if (i === 0) await drzi;
      }),
    );
    await new Promise((r) => setTimeout(r, 100));
    await expect(d.podBravom('r5-druga', async () => 'ok')).resolves.toBe('ok');
    pusti();
    await Promise.all(vrela);
    expect(redosled).toEqual([0, 1, 2, 3, 4]);
    await d.zatvori();
  });
});

describe('R5-7 migracije', () => {
  it('SECURITY DEFINER funkcije imaju pg_temp na kraju search_path-a; nov indeks je ispravan', async () => {
    const f = await sirovo(OWNER_URL(), undefined, (c) =>
      c.query<{ proname: string; proconfig: string[] | null }>(
        `SELECT proname, proconfig FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosecdef ORDER BY proname`,
      ),
    );
    expect(f.rows.length).toBeGreaterThan(0);
    for (const x of f.rows) expect(`${x.proname}: ${x.proconfig?.join(';')}`).toMatch(/search_path=pg_catalog, public, pg_temp$/);
    const i = await sirovo(OWNER_URL(), undefined, (c) =>
      c.query<{ indisvalid: boolean }>(`SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass('receipt_events_late_daily_idx')`),
    );
    expect(i.rows).toEqual([{ indisvalid: true }]);
  });
});
