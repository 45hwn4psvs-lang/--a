// Četvrti Opus pregled: delovi koji zavise od baze i API-ja. PFR je lažni.
import { jeFiskalnaGreska, type ZapisToka } from '@e-most/fiskalno-jezgro';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { BazaZauzeta, Db } from '../src/db/db.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import { zameniSertifikat } from '../src/tenancy/provisioning.js';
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
} from './support/helpers.js';

const MIN = 60_000;
const SAT = 60 * MIN;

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

describe('R4-1 blokirana prodaja u API-ju', () => {
  it('posle 24 h: 409 sale_blocked_needs_operator bez Retry-After; otvara samo provera kod PFR-a', async () => {
    const t = await napraviTenanta(db, 'blokada');
    const k = new Klijent(api.url, t.testKljuc);
    const telo = prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc() });
    const posalji = pfr.posalji.bind(pfr);
    pfr.posalji = (z) => {
      if (z.url.includes('/api/v3/invoices/')) return Promise.resolve({ status: 503, zaglavlja: {}, telo: '{}' });
      if (z.metod === 'POST') return Promise.resolve({ status: 403, zaglavlja: {}, telo: '{}' });
      return posalji(z);
    };
    type G = { error: { code: string; details?: { receipt: { receipt_id: string } } } };
    const prvi = await k.post<G>('/v1/receipts', telo, noviKljuc());
    expect(prvi.status).toBe(422);
    const prolazno = await k.post<G>('/v1/receipts', telo, noviKljuc());
    expect([prolazno.status, prolazno.telo.error.code]).toEqual([409, 'sale_pending_check']);

    sat.napred(25 * SAT);
    // Blokada tek kad ni naknadna provera workera ne dobije odgovor.
    expect((await k.post<G>('/v1/receipts', telo, noviKljuc())).telo.error.code).toBe('sale_pending_check');
    await worker.obradiOrganizaciju(t.org);
    const kljuc = noviKljuc();
    const blok = await k.post<G>('/v1/receipts', telo, kljuc);
    expect([blok.status, blok.telo.error.code, blok.zaglavlja.get('retry-after')]).toEqual([409, 'sale_blocked_needs_operator', null]);
    const id = blok.telo.error.details!.receipt.receipt_id;
    const odluka = { operator: 'Petar', reason: 'PFR trajno ne odgovara' };
    const bezPotvrde = await k.post<G>(`/v1/receipts/${id}/reject`, odluka, noviKljuc());
    expect([bezPotvrde.status, bezPotvrde.telo.error.code]).toEqual([409, 'action_not_allowed']);
    const potvrda = { not_at_tax_authority: { confirmed: true, evidence: 'portal PU: nema računa za ovaj iznos' } };
    const odbaci = await k.post<G>(`/v1/receipts/${id}/reject`, { ...odluka, ...potvrda }, noviKljuc());
    expect([odbaci.status, odbaci.telo.error.code]).toEqual([422, 'manual_resolution_not_supported']);
    pfr.posalji = posalji;
    expect((await k.post('/v1/receipts', telo, kljuc)).status).toBe(201);
  });
});

describe('R4-1 zamena sertifikata i naknadne provere (R5-2)', () => {
  it('otvoren late_check_pending ne koči zamenu (ni komandu ni okidač)', async () => {
    const t = await napraviTenanta(db, 'late-guard');
    const k = new Klijent(api.url, t.testKljuc);
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { order_ref: noviKljuc() }), noviKljuc());
    pfr.ponasanje = 'ok';
    for (let i = 0; i < 4; i++) {
      sat.napred(3 * MIN);
      await worker.obradiOrganizaciju(t.org);
    }
    expect((await k.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo.status).toBe('issued');
    const o = { organizacija: t.org, prodajnoMestoId: t.sandboxMesto, tajnaRef: 'novi-sertifikat' };
    const otvoren = await db.uOrganizaciji(t.org, async (tx) => (await tx.query('SELECT 1 FROM late_check_pending WHERE done_at IS NULL')).rowCount);
    expect(otvoren).toBe(1);
    await saAdminom(async (c) => {
      await c.query('BEGIN');
      await c.query(`SET LOCAL app.organization_id = '${t.org}'`);
      await c.query('UPDATE sales_points SET secret_ref = $2 WHERE id = $1', [t.sandboxMesto, 'novi-sertifikat']);
      await c.query('ROLLBACK');
      await zameniSertifikat(c, o);
    });
  });
});

describe('R4-3 i R4-5 niz brojača u bazi', () => {
  it('brojaciOd vraća samo četiri polja, indeks po issued_at postoji, a rupa se upisuje jednom', async () => {
    const t = await napraviTenanta(db, 'brojac');
    const k = new Klijent(api.url, t.testKljuc);
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    expect(r.status).toBe(201);
    const zapisId = await interniId(t.org, r.telo.id);
    const skladiste = new PgSkladiste(db, t.org, 'sandbox');
    const [b, ...ostali] = await skladiste.brojaciOd(new Date(0));
    expect(ostali).toEqual([]);
    expect(b).toEqual({ zapisId, potpisnik: 'AB12CD34', totalCounter: expect.any(Number), vreme: expect.any(Date) });
    expect(await new PgSkladiste(db, t.org, 'production').brojaciOd(new Date(0))).toEqual([]);

    const indeks = await sirovo(OWNER_URL(), undefined, (c) => c.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname = 'receipts_issued_idx'`));
    expect(indeks.rows[0]?.indexdef).toMatch(/\(organization_id, issued_at\) WHERE \(state = 'FISCALIZED'::text\)/);

    const stavka: ZapisToka = { zapisId, vreme: new Date(), dogadjaj: 'rupa_u_brojacu', detalj: 'AB12CD34:2–3' };
    expect(await Promise.all([skladiste.dodajTokJednom(stavka), skladiste.dodajTokJednom(stavka)])).toEqual(expect.arrayContaining([true, false]));
    expect((await skladiste.tok(zapisId)).filter((x) => x.dogadjaj === 'rupa_u_brojacu')).toHaveLength(1);
  });
});

describe('R4-4 advisory brava', () => {
  const alarmi: string[] = [];
  const log = { info: () => undefined, warn: () => undefined, error: (_p: string, polja?: Record<string, unknown>) => void alarmi.push(String(polja?.['alarm'])) };

  it('konekcija brave prekinuta dok posao traje: greška i alarm, ne tihi uspeh', async () => {
    const d = new Db({ connectionString: APP_URL(), max: 2, applicationName: 'r4-gubitak', log });
    const posao = d.podBravom('r4-gubitak', async () => {
      const prekinuti = await sirovo(APP_URL(), undefined, (c) =>
        c.query(`SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity WHERE application_name = 'r4-gubitak-brava' AND datname = current_database()`),
      );
      expect(prekinuti.rowCount).toBe(1);
      return 'ok';
    });
    await expect(posao).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'BRAVA_IZGUBLJENA'));
    expect(alarmi).toContain('brava_izgubljena');
    await d.zatvori();
  });

  it('zauzeta brava se ne čeka bez kraja (lock_timeout, veza iz pool-a)', async () => {
    const d = new Db({ connectionString: APP_URL(), max: 2, lockTimeoutMs: 100, connectTimeoutMs: 500, log });
    let pusti = (): void => undefined;
    let uzeta = (): void => undefined;
    const drzi = new Promise<void>((r) => (pusti = r));
    const spremna = new Promise<void>((r) => (uzeta = r));
    const prvi = d.podBravom('r4-cekanje', () => (uzeta(), drzi));
    await spremna;
    await expect(d.podBravom('r4-cekanje', async () => 1)).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'U_OBRADI'));
    // Obe konekcije zauzete: treći ne čeka neograničeno ni na vezu.
    const drugi = d.podBravom('r4-drugo', () => drzi);
    // To je preopterećenje (503), a ne sukob oko iste prodaje (409).
    await expect(d.podBravom('r4-trece', async () => 1)).rejects.toBeInstanceOf(BazaZauzeta);
    pusti();
    await Promise.all([prvi, drugi]);
    await d.zatvori();
  });
});
