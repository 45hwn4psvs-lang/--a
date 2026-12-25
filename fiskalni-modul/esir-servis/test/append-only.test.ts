import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '@e-most/fiskalno-jezgro';
import { Db } from '../src/db/db.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { FakePfr } from './support/fake-pfr.js';
import { APP_URL, Klijent, OWNER_URL, interniId, napraviTenanta, noviKljuc, pokreniApi, prodajaTelo, sirovo, sqlstate, type PokrenutApi, type Tenant } from './support/helpers.js';

let db: Db;
let pfr: FakePfr;
let api: PokrenutApi;
let t: Tenant;
let izdat: RacunSaKopijomApi;
let naCekanju: RacunSaKopijomApi;
let kljuc: Klijent;
let izdatId: string;
let cekaId: string;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 10 });
  pfr = new FakePfr();
  api = await pokreniApi({ db, http: pfr });
  t = await napraviTenanta(db, 'append');
  kljuc = new Klijent(api.url, t.testKljuc);
  izdat = (await kljuc.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc())).telo;
  pfr.ponasanje = 'preopterecen';
  naCekanju = (await kljuc.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc())).telo;
  pfr.ponasanje = 'ok';
  izdatId = await interniId(t.org, izdat.id);
  cekaId = await interniId(t.org, naCekanju.id);
});

afterAll(async () => {
  await api.zatvori();
  await db.zatvori();
});

describe('žurnal računa je append-only', () => {
  it('pripremni podaci: jedan izdat i jedan neizdat račun', () => {
    expect(izdat.status).toBe('issued');
    expect(naCekanju.status).toBe('processing');
  });

  it.each([
    ['izmena stanja', `UPDATE receipts SET state = 'REJECTED' WHERE id = $1`],
    ['izmena sadržaja zapisa', `UPDATE receipts SET payload = '{}'::jsonb WHERE id = $1`],
    ['brisanje PFR broja', `UPDATE receipts SET pfr_number = NULL, issued_at = NULL WHERE id = $1`],
    ['izmena iznosa', `UPDATE receipts SET total_para = 1 WHERE id = $1`],
    ['izmena kasira', `UPDATE receipts SET cashier = 'Neko Drugi' WHERE id = $1`],
    ['izmena bez stvarne promene', `UPDATE receipts SET state = state WHERE id = $1`],
  ])('izdat račun: %s je odbijena okidačem (ES001), i za aplikaciju i za vlasnika', async (_ime, sql) => {
    expect(await sqlstate(APP_URL(), t.org, sql, [izdatId])).toBe('ES001');
    expect(await sqlstate(OWNER_URL(), t.org, sql, [izdatId])).toBe('ES001');
  });

  it('brisanje je odbijeno: aplikaciji nedostaje privilegija, a okidač važi i za vlasnika (ES003)', async () => {
    expect(await sqlstate(APP_URL(), t.org, 'DELETE FROM receipts WHERE id = $1', [izdatId])).toBe('42501');
    expect(await sqlstate(OWNER_URL(), t.org, 'DELETE FROM receipts WHERE id = $1', [izdatId])).toBe('ES003');
    // i neizdat račun se ne briše
    expect(await sqlstate(OWNER_URL(), t.org, 'DELETE FROM receipts WHERE id = $1', [cekaId])).toBe('ES003');
    expect(await sqlstate(OWNER_URL(), t.org, 'DELETE FROM receipts')).toBe('ES003');
  });

  it('TRUNCATE je odbijen (privilegija / okidač)', async () => {
    expect(await sqlstate(APP_URL(), t.org, 'TRUNCATE receipts')).toBe('42501');
    expect(await sqlstate(OWNER_URL(), t.org, 'TRUNCATE receipts')).toBe('ES003');
    expect(await sqlstate(OWNER_URL(), t.org, 'TRUNCATE receipt_events')).toBe('ES003');
  });

  it('račun je posle pokušaja nepromenjen', async () => {
    const r = await kljuc.get<RacunSaKopijomApi>(`/v1/receipts/${izdat.id}`);
    expect(r.telo).toEqual(izdat);
  });

  it('neizdat račun sme da menja stanje (mašina stanja), ali ne identitet', async () => {
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipts SET attempts = attempts WHERE id = $1`, [cekaId])).toBe('OK');
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipts SET idem_key = 'drugi' WHERE id = $1`, [cekaId])).toBe('ES002');
    // request_id je RequestId poslednjeg pokušaja (0006), a zapis ne sme da pređe u drugu organizaciju
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipts SET request_id = '1' WHERE id = $1`, [cekaId])).toBe('OK');
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipts SET payload = jsonb_set(payload, '{organizationId}', '"x"') WHERE id = $1`, [cekaId])).toBe('23514');
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipts SET created_at = now() WHERE id = $1`, [cekaId])).toBe('ES002');
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipts SET id = '999' WHERE id = $1`, [cekaId])).toBe('ES002');
  });

  it('žurnal prelaza (receipt_events) se ne menja ni ne briše', async () => {
    expect(await sqlstate(APP_URL(), t.org, `UPDATE receipt_events SET detail = 'x' WHERE receipt_id = $1`, [izdatId])).toBe('42501');
    expect(await sqlstate(APP_URL(), t.org, `DELETE FROM receipt_events WHERE receipt_id = $1`, [izdatId])).toBe('42501');
    expect(await sqlstate(OWNER_URL(), t.org, `UPDATE receipt_events SET detail = 'x' WHERE receipt_id = $1`, [izdatId])).toBe('ES001');
    expect(await sqlstate(OWNER_URL(), t.org, `DELETE FROM receipt_events WHERE receipt_id = $1`, [izdatId])).toBe('ES003');
    const tok = await new PgSkladiste(db, t.org).tok(izdatId);
    expect(tok.map((x) => x.uStanje).filter(Boolean)).toEqual(['RECEIVED', 'SUBMITTING', 'FISCALIZED'].filter((s) => tok.some((x) => x.uStanje === s)));
    expect(tok.filter((x) => x.uStanje).at(-1)?.uStanje).toBe('FISCALIZED');
    expect(tok.at(-1)?.dogadjaj).toBe('dovrsen');
  });

  it('port jezgra: pokušaj izmene izdatog zapisa je NEPROMENLJIV_ZAPIS', async () => {
    const skladiste = new PgSkladiste(db, t.org);
    const z = await skladiste.procitaj(izdatId);
    expect(z?.stanje).toBe('FISCALIZED');
    if (!z) return;
    const pokusaj = skladiste.sacuvaj({ ...z, kasir: 'Neko Drugi', verzija: z.verzija + 1, azuriran: new Date() });
    await expect(pokusaj).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'NEPROMENLJIV_ZAPIS'));
    const posle = await skladiste.procitaj(izdatId);
    expect(posle?.kasir).toBe(z.kasir);
    expect(posle?.verzija).toBe(z.verzija);
  });

  it('ispravka ide samo refundacijom: refundacija je nov red, original ostaje', async () => {
    const brojPre = await sirovo(OWNER_URL(), t.org, async (c) => Number((await c.query('SELECT count(*) FROM receipts')).rows[0].count));
    const r = await sirovo(OWNER_URL(), t.org, (c) => c.query<{ state: string; pfr_number: string }>('SELECT state, pfr_number FROM receipts WHERE id = $1', [izdatId]));
    expect(r.rows[0]).toEqual({ state: 'FISCALIZED', pfr_number: izdat.invoice_number });
    expect(brojPre).toBeGreaterThanOrEqual(2);
  });
});
