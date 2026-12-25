import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { Db } from '../src/db/db.js';
import { postaviWebhook } from '../src/worker/webhook-endpoint.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { FakePfr } from './support/fake-pfr.js';
import {
  APP_URL,
  Klijent,
  OWNER_URL,
  gotovinskaProdaja,
  interniId, napraviTenanta,
  noviKljuc,
  pokreniApi,
  prodajaTelo,
  sirovo,
  sqlstate,
  type PokrenutApi,
  type Tenant,
} from './support/helpers.js';

const TABELE = [
  'organizations',
  'taxpayers',
  'premises',
  'sales_points',
  'api_keys',
  'idempotency_keys',
  'receipts',
  'receipt_events',
  'outbox',
  'advance_chains',
  'tax_rate_snapshots',
  'receipt_finalization',
  'late_check_pending',
  'webhook_endpoints',
] as const;

let db: Db;
let pfr: FakePfr;
let api: PokrenutApi;
let a: Tenant;
let b: Tenant;
let racunA: RacunSaKopijomApi;
let racunB: RacunSaKopijomApi;
let ka: Klijent;
let kb: Klijent;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 10 });
  pfr = new FakePfr();
  api = await pokreniApi({ db, http: pfr });
  a = await napraviTenanta(db, 'rls-A');
  b = await napraviTenanta(db, 'rls-B');
  ka = new Klijent(api.url, a.testKljuc);
  kb = new Klijent(api.url, b.testKljuc);
  racunA = (await ka.post<RacunSaKopijomApi>('/v1/receipts', gotovinskaProdaja(a.sandboxMesto), noviKljuc())).telo;
  racunB = (await kb.post<RacunSaKopijomApi>('/v1/receipts', gotovinskaProdaja(b.sandboxMesto), noviKljuc())).telo;
  expect(racunA.status).toBe('issued');
  expect(racunB.status).toBe('issued');
  // Avansni lanac nema API, pa se upisuje kroz port jezgra za obe organizacije.
  const admin = new pg.Client({ connectionString: OWNER_URL() });
  await admin.connect();
  for (const t of [a, b]) await postaviWebhook(admin, { organizacija: t.org, url: 'https://primalac.example.invalid/h', tajnaRef: `rls-${t.org}` });
  await admin.end();
  for (const t of [a, b]) {
    await new PgSkladiste(db, t.org).sacuvajLanac({
      id: `lanac:${t.org}`,
      porudzbina: `POR-${t.org}`,
      fiskalnoMestoId: t.sandboxMesto,
      dokumenti: [],
      uvezen: false,
      razlozi: [],
    });
    // Red posla naknadne provere nastaje tek posle ponovljenog slanja, pa se upisuje direktno.
    await db.uOrganizaciji(t.org, (tx) =>
      tx.query(`INSERT INTO late_check_pending (organization_id, receipt_id, resolved_at) VALUES ($1, 'rls-seed', now())`, [t.org]),
    );
  }
});

afterAll(async () => {
  await api.zatvori();
  await db.zatvori();
});

describe('katalog: uloge i politike', () => {
  it('esir_app nije superuser, nema BYPASSRLS i ne poseduje nijednu tabelu', async () => {
    const r = await sirovo(APP_URL(), undefined, async (c) => {
      const uloga = await c.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
        `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user`,
      );
      const vlasnistvo = await c.query<{ relname: string; vlasnik: string }>(
        `SELECT c.relname, pg_get_userbyid(c.relowner) AS vlasnik FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm', 'S', 'f', 'p')`,
      );
      const trenutna = await c.query<{ current_user: string }>('SELECT current_user');
      return { uloga: uloga.rows[0], vlasnistvo: vlasnistvo.rows, trenutna: trenutna.rows[0]?.current_user };
    });
    expect(r.trenutna).toBe('esir_app');
    expect(r.uloga).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
    expect(r.vlasnistvo.length).toBeGreaterThan(10);
    expect(r.vlasnistvo.filter((x) => x.vlasnik === 'esir_app')).toEqual([]);
  });

  it('svaka tabela sa organization_id ima RLS ENABLE + FORCE i politiku po app.organization_id', async () => {
    const r = await sirovo(APP_URL(), undefined, async (c) => {
      const tabele = await c.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r'
            AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'organization_id' AND NOT a.attisdropped)
          ORDER BY c.relname`,
      );
      const sve = await c.query<{ relname: string }>(
        `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'schema_migrations'`,
      );
      const politike = await c.query<{ tablename: string; qual: string; with_check: string }>(
        `SELECT tablename, qual, with_check FROM pg_policies WHERE policyname = 'tenant_isolation'`,
      );
      return { tabele: tabele.rows, sve: sve.rows.map((x) => x.relname).sort(), politike: politike.rows };
    });
    // organization_id je na svakoj tabeli (osim infrastrukturne schema_migrations)
    expect(r.tabele.map((x) => x.relname).sort()).toEqual(r.sve);
    expect(r.sve).toEqual([...TABELE].sort());
    for (const t of r.tabele) {
      expect(t.relrowsecurity, `${t.relname} ENABLE`).toBe(true);
      expect(t.relforcerowsecurity, `${t.relname} FORCE`).toBe(true);
    }
    expect(r.politike.map((p) => p.tablename).sort()).toEqual([...TABELE].sort());
    for (const p of r.politike) {
      expect(p.qual).toContain('app_current_org()');
      expect(p.with_check).toContain('app_current_org()');
    }
  });

  it('FORCE RLS važi i za vlasnika šeme: bez konteksta ne vidi ništa, sa kontekstom samo svoju organizaciju', async () => {
    for (const tabela of TABELE) {
      const bez = await sirovo(OWNER_URL(), undefined, (c) => c.query(`SELECT 1 FROM ${tabela}`));
      expect(bez.rowCount, `${tabela}: vlasnik bez konteksta`).toBe(0);
      const sa = await sirovo(OWNER_URL(), a.org, (c) => c.query(`SELECT 1 FROM ${tabela} WHERE organization_id <> $1`, [a.org]));
      expect(sa.rowCount, `${tabela}: vlasnik, tuđi redovi`).toBe(0);
    }
    const uloga = await sirovo(OWNER_URL(), undefined, (c) =>
      c.query<{ rolsuper: boolean; rolbypassrls: boolean }>(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`),
    );
    expect(uloga.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('aplikacija ne može da isključi RLS, preuzme ulogu vlasnika ni da zaobiđe okidače', async () => {
    expect(await sqlstate(APP_URL(), a.org, 'ALTER TABLE receipts DISABLE ROW LEVEL SECURITY')).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, 'ALTER TABLE receipts NO FORCE ROW LEVEL SECURITY')).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, 'ALTER TABLE receipts DISABLE TRIGGER ALL')).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, 'SET ROLE esir_owner')).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, `SET session_replication_role = 'replica'`)).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, 'DROP POLICY tenant_isolation ON receipts')).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, 'CREATE TABLE ukradeno (x int)')).toBe('42501');
  });
});

describe('izolacija podataka kroz ulogu esir_app', () => {
  it.each(TABELE)('%s: organizacija vidi samo svoje redove (a ima ih)', async (tabela) => {
    for (const [tenant, tudji] of [[a, b], [b, a]] as const) {
      const r = await sirovo(APP_URL(), tenant.org, (c) =>
        c.query<{ svi: string; tudji: string }>(`SELECT count(*) AS svi, count(*) FILTER (WHERE organization_id <> $1) AS tudji FROM ${tabela}`, [tenant.org]),
      );
      expect(Number(r.rows[0]?.svi), `${tabela}: ima redova`).toBeGreaterThan(0);
      expect(Number(r.rows[0]?.tudji), `${tabela}: tuđi redovi`).toBe(0);
      const pitaoTudje = await sirovo(APP_URL(), tenant.org, (c) => c.query(`SELECT 1 FROM ${tabela} WHERE organization_id = $1`, [tudji.org]));
      expect(pitaoTudje.rowCount, `${tabela}: eksplicitan upit za tuđe`).toBe(0);
    }
  });

  it.each(TABELE)('%s: bez konteksta organizacije se ne vidi ništa', async (tabela) => {
    const r = await sirovo(APP_URL(), undefined, (c) => c.query(`SELECT 1 FROM ${tabela}`));
    expect(r.rowCount).toBe(0);
  });

  it('upis u tuđu organizaciju je odbijen politikom (42501), a FK ne prelazi granicu organizacije', async () => {
    expect(await sqlstate(APP_URL(), a.org, `INSERT INTO taxpayers (organization_id, pib, name) VALUES ($1, '123456789', 'tuđ')`, [b.org])).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, `INSERT INTO api_keys (organization_id, name, environment, key_prefix, key_hash) VALUES ($1, 'k', 'test', 'test_aaaaaa', repeat('a', 64))`, [b.org])).toBe('42501');
    expect(await sqlstate(APP_URL(), a.org, `INSERT INTO outbox (organization_id, event_key, kind, payload) VALUES ($1, 'x', 'k', '{}')`, [b.org])).toBe('42501');
    expect(await sqlstate(APP_URL(), undefined, `INSERT INTO organizations (name) VALUES ('bez konteksta')`)).toBe('42501');
    // sopstvena organizacija, ali roditelj iz tuđe: kompozitni FK ga ne nalazi
    const tuđObveznik = await sirovo(OWNER_URL(), b.org, (c) => c.query<{ id: string }>('SELECT id FROM taxpayers'));
    const id = tuđObveznik.rows[0]?.id;
    expect(await sqlstate(APP_URL(), a.org, `INSERT INTO premises (organization_id, taxpayer_id, code, name) VALUES ($1, $2, 'P', 'P')`, [a.org, id])).toBe('23503');
  });

  it('izmena i brisanje tuđih redova ne pogađa nijedan red', async () => {
    const r = await sirovo(APP_URL(), a.org, async (c) => {
      const u1 = await c.query(`UPDATE sales_points SET name = 'otet' WHERE organization_id = $1`, [b.org]);
      const u2 = await c.query(`UPDATE receipts SET state = 'REJECTED' WHERE organization_id = $1`, [b.org]);
      const d1 = await c.query(`DELETE FROM idempotency_keys WHERE organization_id = $1`, [b.org]);
      const d2 = await c.query(`DELETE FROM advance_chains WHERE organization_id = $1`, [b.org]);
      const u3 = await c.query(`UPDATE api_keys SET revoked_at = now() WHERE organization_id = $1`, [b.org]);
      return [u1.rowCount, u2.rowCount, d1.rowCount, d2.rowCount, u3.rowCount];
    });
    expect(r).toEqual([0, 0, 0, 0, 0]);
    // B je i dalje čitav
    expect((await kb.get(`/v1/receipts/${racunB.id}`)).status).toBe(200);
    expect((await kb.get('/v1/status')).status).toBe(200);
  });

  it('neispravan app.organization_id zatvara pristup umesto da ga otvori', async () => {
    const stanje = await sirovo(APP_URL(), undefined, async (c) => {
      await c.query(`SET LOCAL app.organization_id = 'nije-uuid'`);
      try {
        await c.query('SELECT 1 FROM receipts');
        return 'OK';
      } catch (e) {
        return (e as { code?: string }).code;
      }
    });
    expect(stanje).toBe('22P02');
    const prazno = await sirovo(APP_URL(), undefined, async (c) => {
      await c.query(`SET LOCAL app.organization_id = ''`);
      return (await c.query('SELECT 1 FROM receipts')).rowCount;
    });
    expect(prazno).toBe(0);
  });

  it('konekcija iz poola ne nosi kontekst prethodne transakcije', async () => {
    const jedna = new Db({ connectionString: APP_URL(), max: 1 });
    try {
      const svoji = await jedna.uOrganizaciji(a.org, (tx) => tx.query('SELECT 1 FROM receipts'));
      expect(svoji.rowCount).toBeGreaterThan(0);
      // ista (jedina) konekcija, bez konteksta
      const posle = await jedna.bezOrganizacije('SELECT 1 FROM receipts');
      expect(posle).toHaveLength(0);
      // greška usred transakcije ne ostavlja kontekst
      await expect(jedna.uOrganizaciji(a.org, (tx) => tx.query('SELECT nepostojeca FROM receipts'))).rejects.toThrow();
      expect(await jedna.bezOrganizacije('SELECT 1 FROM taxpayers')).toHaveLength(0);
    } finally {
      await jedna.zatvori();
    }
  });

  it('SECURITY DEFINER funkcije vraćaju samo ono što moraju, a direktan upit na api_keys nema pristup', async () => {
    const direktno = await sirovo(APP_URL(), undefined, (c) => c.query('SELECT key_hash FROM api_keys'));
    expect(direktno.rowCount).toBe(0);
    const orgs = await sirovo(APP_URL(), undefined, (c) => c.query<{ esir_orgs_with_work: string }>('SELECT esir_orgs_with_work(now())'));
    for (const red of orgs.rows) expect(red.esir_orgs_with_work).toMatch(/^[0-9a-f-]{36}$/);
    const nista = await sirovo(APP_URL(), undefined, (c) => c.query(`SELECT * FROM esir_auth_api_key(repeat('0', 64))`));
    expect(nista.rowCount).toBe(0);
  });
});

describe('izolacija kroz API i port jezgra', () => {
  it('tuđi račun je 404 (po id-u), tuđe prodajno mesto je 404, tuđi original je 404', async () => {
    expect((await ka.get(`/v1/receipts/${racunB.id}`)).status).toBe(404);
    expect((await kb.get(`/v1/receipts/${racunA.id}`)).status).toBe(404);

    const mesto = await ka.post('/v1/receipts', prodajaTelo(b.sandboxMesto), noviKljuc());
    expect(mesto.status).toBe(404);
    expect(mesto.telo).toMatchObject({ error: { code: 'sales_point_not_found' } });
    expect((await ka.get(`/v1/status?sales_point_id=${b.sandboxMesto}`)).status).toBe(404);

    const postovaPre = pfr.brojPostova;
    const refund = await ka.post(
      '/v1/receipts',
      { type: 'refund', reference: { original_invoice_number: racunB.invoice_number }, buyer: { id: '10:123456789' } },
      noviKljuc(),
    );
    expect(refund.status).toBe(404);
    expect(refund.telo).toMatchObject({ error: { code: 'original_not_found' } });
    const kopija = await ka.post('/v1/receipts', { type: 'copy', reference: { original_invoice_number: racunB.invoice_number } }, noviKljuc());
    expect(kopija.status).toBe(404);
    expect(pfr.brojPostova).toBe(postovaPre);
  });

  it('PgSkladiste jedne organizacije ne vidi račune druge (po id-u, PFR broju, ključu, stanju, listi)', async () => {
    const skladisteA = new PgSkladiste(db, a.org);
    const idB = await interniId(b.org, racunB.id);
    expect(await skladisteA.procitaj(idB)).toBeUndefined();
    expect(await skladisteA.idZaJavni(racunB.id)).toBeUndefined();
    expect(await skladisteA.poPfrBroju(racunB.invoice_number as string)).toBeUndefined();
    expect(await skladisteA.poPfrBroju(racunA.invoice_number as string)).toBeDefined();
    expect((await skladisteA.sviZapisi()).some((z) => z.id === idB)).toBe(false);
    expect((await skladisteA.uStanju(['FISCALIZED'])).some((z) => z.id === idB)).toBe(false);
    expect(await skladisteA.lanacPorudzbine(`POR-${b.org}`)).toBeUndefined();
    expect(await skladisteA.lanacPorudzbine(`POR-${a.org}`)).toBeDefined();
    expect((await skladisteA.sviLanci()).map((l) => l.id)).toEqual([`lanac:${a.org}`]);
    expect(await skladisteA.stope(b.sandboxMesto)).toBeUndefined();
  });

  it('isti Idempotency-Key u dve organizacije su dva nezavisna ključa', async () => {
    const kljuc = noviKljuc();
    const ra = await ka.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(a.sandboxMesto), kljuc);
    const rb = await kb.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(b.sandboxMesto), kljuc);
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(ra.telo.id).not.toBe(rb.telo.id);
  });

  it('opoziv ključa jedne organizacije ne dira drugu', async () => {
    const c = new pg.Client({ connectionString: APP_URL() });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SET LOCAL app.organization_id = '${a.org}'`);
      const r = await c.query(`UPDATE api_keys SET name = name RETURNING id`);
      expect(r.rows.map((x: { id: string }) => x.id).sort()).toEqual([a.liveKljucId, a.testKljucId].sort());
      await c.query('ROLLBACK');
    } finally {
      await c.end();
    }
  });
});
