import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db.js';
import { opozoviApiKljuc } from '../src/tenancy/provisioning.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { FakePfr } from './support/fake-pfr.js';
import { APP_URL, Klijent, gotovinskaProdaja, napraviTenanta, noviKljuc, pokreniApi, prodajaTelo, type PokrenutApi, type Tenant } from './support/helpers.js';

const RESENJE = { broj: '123-45/2027', ibEsir: 'IB-TEST-01', verzija: '1.0.0' };

let db: Db;
let pfr: FakePfr;
let sandboxApi: PokrenutApi;
let odobrenApi: PokrenutApi;
let t: Tenant;
let test: Klijent;
let live: Klijent;
let liveOdobren: Klijent;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 20 });
  pfr = new FakePfr();
  sandboxApi = await pokreniApi({ db, http: pfr });
  odobrenApi = await pokreniApi({ db, http: pfr, config: { resenjePU: RESENJE } });
  t = await napraviTenanta(db, 'api');
  test = new Klijent(sandboxApi.url, t.testKljuc);
  live = new Klijent(sandboxApi.url, t.liveKljuc);
  liveOdobren = new Klijent(odobrenApi.url, t.liveKljuc);
});

afterAll(async () => {
  await sandboxApi.zatvori();
  await odobrenApi.zatvori();
  await db.zatvori();
});

/** Prodaja na produkciji: live_ ključ traži order_ref, svaka je nova porudžbina. */
const ziva = (p: Record<string, unknown> = {}): Record<string, unknown> => prodajaTelo(t.produkcijaMesto, { order_ref: noviKljuc(), ...p });

describe('autentifikacija', () => {
  it('bez ključa, sa neispravnim ključem i sa opozvanim ključem je 401', async () => {
    const bez = await new Klijent(sandboxApi.url).get('/v1/status');
    expect(bez.status).toBe(401);
    expect(bez.zaglavlja.get('www-authenticate')).toBe('Bearer');
    expect(bez.telo).toMatchObject({ error: { code: 'unauthorized' } });

    const pogresan = await new Klijent(sandboxApi.url, 'test_' + 'x'.repeat(40)).get('/v1/status');
    expect(pogresan.status).toBe(401);
    const nijeNas = await new Klijent(sandboxApi.url, 'sk-nesto').get('/v1/status');
    expect(nijeNas.status).toBe(401);

    const drugi = await napraviTenanta(db, 'opozvan');
    expect((await new Klijent(sandboxApi.url, drugi.testKljuc).get('/v1/status')).status).toBe(200);
    await opozoviApiKljuc(db, drugi.org, drugi.testKljucId);
    expect((await new Klijent(sandboxApi.url, drugi.testKljuc).get('/v1/status')).status).toBe(401);
  });

  it('/health ne traži ključ', async () => {
    const r = await new Klijent(sandboxApi.url).get<{ status: string; db: string }>('/health');
    expect(r.status).toBe(200);
    expect(r.telo).toMatchObject({ status: 'ok', db: 'up' });
  });

  it('ključ u bazi je samo SHA-256 (pun ključ se ne čuva)', async () => {
    const r = await db.uOrganizaciji(t.org, (tx) => tx.query<{ key_hash: string; key_prefix: string }>('SELECT key_hash, key_prefix FROM api_keys WHERE id = $1', [t.testKljucId]));
    const red = r.rows[0];
    expect(red?.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(red?.key_prefix.startsWith('test_')).toBe(true);
    expect(t.testKljuc).not.toContain(red?.key_hash ?? 'x');
    expect(red?.key_prefix.length).toBeLessThan(t.testKljuc.length);
  });
});

describe('test_ i live_ ključevi', () => {
  it('test_ ključ stiže samo do sandbox mesta, a PFR dobija traženu vrstu (uzorci za odobrenje)', async () => {
    for (const [tip, fiskalna] of [['normal', 'Normal'], ['proforma', 'Proforma'], ['training', 'Training']] as const) {
      const r = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { type: tip }), noviKljuc());
      expect(r.status, tip).toBe(201);
      expect(r.telo).toMatchObject({ environment: 'sandbox', type: tip, fiscal_type: fiskalna, status: 'issued', state: 'fiscalized' });
      const poslat = JSON.parse(pfr.zahteviPoPutanji('POST', '/api/v3/invoices').at(-1)?.telo ?? '{}') as { invoiceType: string };
      expect(poslat.invoiceType, tip).toBe(fiskalna);
    }
  });

  it('sandbox prodaja je pravi Promet, ali njen događaj ne razdužuje zalihe', async () => {
    const s = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    const p = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva(), noviKljuc());
    const razduzi = async (broj: string | null): Promise<boolean> => {
      const r = await db.uOrganizaciji(t.org, (tx) =>
        tx.query<{ r: boolean }>(`SELECT (payload->>'razduziZalihe')::boolean AS r FROM outbox WHERE event_key = $1`, [`${broj}:racun.fiskalizovan`]),
      );
      return r.rows[0]!.r;
    };
    expect([await razduzi(s.telo.invoice_number), await razduzi(p.telo.invoice_number)]).toEqual([false, true]);
  });

  it('test_ ključ ne vidi produkcijsko mesto, a live_ ne vidi sandbox mesto (404)', async () => {
    const postovaPre = pfr.brojPostova;
    const a = await test.post('/v1/receipts', prodajaTelo(t.produkcijaMesto), noviKljuc());
    expect(a.status).toBe(404);
    expect(a.telo).toMatchObject({ error: { code: 'sales_point_not_found' } });
    const b = await liveOdobren.post('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    expect(b.status).toBe(404);
    expect(pfr.brojPostova).toBe(postovaPre);
  });

  it('račun iz jednog okruženja se ne vidi drugim ključem', async () => {
    const r = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    expect((await test.get(`/v1/receipts/${r.telo.id}`)).status).toBe(200);
    expect((await live.get(`/v1/receipts/${r.telo.id}`)).status).toBe(404);
  });

  it('training traži test_ ključ', async () => {
    const ok = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { type: 'training' }), noviKljuc());
    expect(ok.status).toBe(201);
    expect(ok.telo.fiscal_type).toBe('Training');
    const ne = await liveOdobren.post('/v1/receipts', prodajaTelo(t.produkcijaMesto, { type: 'training' }), noviKljuc());
    expect(ne.status).toBe(422);
    expect(ne.telo).toMatchObject({ error: { code: 'training_requires_test_key' } });
  });

  it('produkcijsko mesto bez rešenja PU je zaključano: račun ne ide PFR-u i čeka pregled', async () => {
    const postovaPre = pfr.brojPostova;
    const r = await live.post<{ error: { code: string; details: { receipt: RacunSaKopijomApi } } }>('/v1/receipts', ziva(), noviKljuc());
    expect(r.status).toBe(422);
    expect(r.telo.error.code).toBe('receipt_needs_review');
    expect(r.telo.error.details.receipt.reasons.map((x) => x.code)).toContain('mesto_zakljucano');
    expect(r.telo.error.details.receipt.state).toBe('created');
    expect(pfr.brojPostova).toBe(postovaPre);
  });
});

describe('order_ref i ključ prodaje', () => {
  it('live_ ključ bez order_ref je 422 i ne troši Idempotency-Key', async () => {
    const kljuc = noviKljuc();
    const pre = pfr.brojPostova;
    const bez = await liveOdobren.post('/v1/receipts', prodajaTelo(t.produkcijaMesto), kljuc);
    expect([bez.status, bez.telo]).toMatchObject([422, { error: { code: 'order_ref_required' } }]);
    expect(pfr.brojPostova).toBe(pre);
    expect((await liveOdobren.post('/v1/receipts', ziva(), kljuc)).status).toBe(201);
  });

  it('ista porudžbina sa drugim sadržajem je 409 sale_already_recorded; sa `deo` je nov račun', async () => {
    const order_ref = noviKljuc();
    const prvi = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva({ order_ref }), noviKljuc());
    const pre = pfr.brojPostova;
    const ponovo = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva({ order_ref }), noviKljuc());
    expect([ponovo.status, ponovo.telo.id]).toEqual([200, prvi.telo.id]);
    const drugo = { order_ref, items: [{ name: 'Lepak kom', quantity: '1', unit_price: '1200.00', tax_category: 'S20' }], payments: [{ method: 'card', amount: '1200.00' }] };
    const kljuc = noviKljuc();
    const zauzeto = await liveOdobren.post('/v1/receipts', ziva(drugo), kljuc);
    expect([zauzeto.status, zauzeto.telo]).toMatchObject([409, { error: { code: 'sale_already_recorded' } }]);
    expect(pfr.brojPostova).toBe(pre);
    expect((await liveOdobren.post('/v1/receipts', ziva({ ...drugo, deo: 'dopuna' }), noviKljuc())).status).toBe(201);
  });
});

describe('vrste dokumenata (produkcija sa rešenjem PU, lažni PFR)', () => {
  it('normal i proforma idu kao svoje vrste; avans ide samo preko /v1/advances', async () => {
    expect((await liveOdobren.post('/v1/receipts', ziva({ type: 'advance' }), noviKljuc())).status).toBe(422);
    for (const [tip, fiskalna] of [['normal', 'Normal'], ['proforma', 'Proforma']] as const) {
      const r = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva({ type: tip }), noviKljuc());
      expect(r.status, tip).toBe(201);
      expect(r.telo).toMatchObject({ type: tip, fiscal_type: fiskalna, environment: 'production', transaction: 'sale', status: 'issued' });
      expect(r.telo.invoice_number).toMatch(/^FAKE0001-/);
      expect(r.telo.tax_items).toEqual([{ label: 'Ђ', rate_percent: '20.00', tax_amount: '5033.33' }]);
    }
  });

  it('copy: kopija izdatog računa sa referencom na original', async () => {
    const original = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva(), noviKljuc());
    const kopija = await liveOdobren.post<RacunSaKopijomApi>(
      '/v1/receipts',
      { type: 'copy', reference: { original_invoice_number: original.telo.invoice_number } },
      noviKljuc(),
    );
    expect(kopija.status).toBe(201);
    expect(kopija.telo).toMatchObject({
      type: 'copy',
      fiscal_type: 'Copy',
      transaction: 'sale',
      reference_invoice_number: original.telo.invoice_number,
      original_receipt_id: original.telo.id,
    });
    const poslat = JSON.parse(pfr.zahteviPoPutanji('POST', '/api/v3/invoices').at(-1)?.telo ?? '{}') as Record<string, string>;
    expect(poslat.invoiceType).toBe('Copy');
    expect(poslat.referentDocumentNumber).toBe(original.telo.invoice_number);
  });

  it('refund sa referencom na original: cela refundacija, kod gotovine uz kopiju', async () => {
    const original = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', gotovinskaProdaja(t.produkcijaMesto, { order_ref: noviKljuc() }), noviKljuc());
    const r = await liveOdobren.post<RacunSaKopijomApi>(
      '/v1/receipts',
      { type: 'refund', reference: { original_invoice_number: original.telo.invoice_number }, buyer: { id: '10:123456789' } },
      noviKljuc(),
    );
    expect(r.status).toBe(201);
    expect(r.telo).toMatchObject({
      type: 'refund',
      transaction: 'refund',
      status: 'issued',
      total: '30200.00',
      reference_invoice_number: original.telo.invoice_number,
      original_receipt_id: original.telo.id,
    });
    expect(r.telo.copy).toMatchObject({ type: 'copy', transaction: 'refund', status: 'issued' });
    const refundTelo = JSON.parse(pfr.zahteviPoPutanji('POST', '/api/v3/invoices').at(-2)?.telo ?? '{}') as Record<string, string>;
    expect(refundTelo).toMatchObject({ transactionType: 'Refund', buyerId: '10:123456789', referentDocumentNumber: original.telo.invoice_number });
  });

  it('delimična refundacija po stavkama i zaštita od refundacije preko originala', async () => {
    const original = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva(), noviKljuc());
    const ref = { original_invoice_number: original.telo.invoice_number };
    const buyer = { id: '10:123456789' };
    const prva = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', { type: 'refund', reference: ref, buyer, items: [{ index: 0, quantity: '1' }] }, noviKljuc());
    expect(prva.status).toBe(201);
    expect(prva.telo.total).toBe('14500.00');
    expect(prva.telo.copy).toBeNull(); // plaćeno karticom: bez kopije sa potpisom
    const previse = await liveOdobren.post('/v1/receipts', { type: 'refund', reference: ref, buyer, items: [{ index: 0, quantity: '2' }] }, noviKljuc());
    expect(previse.status).toBe(409);
    expect(previse.telo).toMatchObject({ error: { code: 'refund_exceeds_original' } });
  });

  it('refund traži kupca, a nepoznat original je 404', async () => {
    const original = await liveOdobren.post<RacunSaKopijomApi>('/v1/receipts', ziva(), noviKljuc());
    const bezKupca = await liveOdobren.post('/v1/receipts', { type: 'refund', reference: { original_invoice_number: original.telo.invoice_number } }, noviKljuc());
    expect(bezKupca.status).toBe(422);
    expect(bezKupca.telo).toMatchObject({ error: { code: 'validation_failed' } });
    const nema = await liveOdobren.post('/v1/receipts', { type: 'refund', reference: { original_invoice_number: 'NEMA-GA-1' }, buyer: { id: '10:123456789' } }, noviKljuc());
    expect(nema.status).toBe(404);
    expect(nema.telo).toMatchObject({ error: { code: 'original_not_found' } });
    const losKupac = await liveOdobren.post('/v1/receipts', { type: 'refund', reference: { original_invoice_number: original.telo.invoice_number }, buyer: { id: 'bez-sifre' } }, noviKljuc());
    expect(losKupac.status).toBe(422);
    expect(losKupac.telo).toMatchObject({ error: { code: 'invalid_buyer' } });
  });

  it('kopija sandbox prodaje radi; kopija obuke nije dozvoljena', async () => {
    const original = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    const telo = { type: 'copy', reference: { original_invoice_number: original.telo.invoice_number } };
    const kopija = await test.post<RacunSaKopijomApi>('/v1/receipts', telo, noviKljuc());
    expect(kopija.status).toBe(201);
    expect(kopija.telo).toMatchObject({ environment: 'sandbox', type: 'copy', fiscal_type: 'Copy', original_receipt_id: original.telo.id });
    expect((await liveOdobren.post('/v1/receipts', telo, noviKljuc())).status).toBe(404);

    const obuka = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { type: 'training' }), noviKljuc());
    const ne = await test.post('/v1/receipts', { type: 'copy', reference: { original_invoice_number: obuka.telo.invoice_number } }, noviKljuc());
    expect([ne.status, ne.telo]).toMatchObject([409, { error: { code: 'action_not_allowed' } }]);
  });
});

describe('provere zahteva', () => {
  it('nepoznata polja, loše decimale i prazne stavke su 422 sa putanjom polja', async () => {
    const k = test;
    const sa = (p: Record<string, unknown>) => k.post<{ error: { code: string; details: { path: string }[] } }>('/v1/receipts', prodajaTelo(t.sandboxMesto, p), noviKljuc());
    expect((await sa({ nesto: 1 })).status).toBe(422);
    const loseCene = await sa({ items: [{ name: 'x', quantity: '1', unit_price: '10.123', tax_category: 'S20' }] });
    expect(loseCene.status).toBe(422);
    expect(loseCene.telo.error.details.some((d) => d.path.startsWith('items.0.unit_price'))).toBe(true);
    expect((await sa({ items: [] })).status).toBe(422);
    expect((await sa({ sales_point_id: 'nije-uuid' })).status).toBe(422);
    expect((await sa({ type: 'nepoznato' })).status).toBe(422);
  });

  it('očekivani iznos mora da se poklopi do pare', async () => {
    const r = await test.post('/v1/receipts', prodajaTelo(t.sandboxMesto, { expected_total: '30200.01' }), noviKljuc());
    expect(r.status).toBe(422);
    expect(r.telo).toMatchObject({ error: { code: 'total_mismatch' } });
    const ok = await test.post('/v1/receipts', prodajaTelo(t.sandboxMesto, { expected_total: '30200.00' }), noviKljuc());
    expect(ok.status).toBe(201);
  });

  it('popust, kusur i više plaćanja', async () => {
    const r = await test.post<RacunSaKopijomApi>(
      '/v1/receipts',
      prodajaTelo(t.sandboxMesto, {
        discount: '200.00',
        payments: [
          { method: 'card', amount: '20000.00' },
          { method: 'cash', amount: '10100.00', change: '100.00' },
        ],
      }),
      noviKljuc(),
    );
    expect(r.status).toBe(201);
    expect(r.telo.total).toBe('30000.00');
    expect(r.telo.payments).toEqual([
      { method: 'cash', amount: '10000.00' },
      { method: 'card', amount: '20000.00' },
    ]);
  });

  it('pokvaren JSON je 400, a nepoznata putanja 404 u istom obliku greške', async () => {
    const lose = await test.zovi('POST', '/v1/receipts', '{nije json', { 'Idempotency-Key': noviKljuc() });
    expect(lose.status).toBe(400);
    expect(lose.telo).toMatchObject({ error: { code: 'invalid_json' } });
    const nema = await test.get('/v1/nema-toga');
    expect(nema.status).toBe(404);
    expect(nema.telo).toMatchObject({ error: { code: 'not_found' } });
    expect(typeof (nema.telo as { error: { request_id: string } }).error.request_id).toBe('string');
  });
});

describe('GET /v1/receipts/:id', () => {
  it('vraća isti račun kao POST; nepoznat ili neispravan id je 404', async () => {
    const r = await test.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    const g = await test.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`);
    expect(g.status).toBe(200);
    expect(g.telo).toEqual(r.telo);
    expect((await test.get('/v1/receipts/123456789')).status).toBe(404);
    expect((await test.get('/v1/receipts/abc')).status).toBe(404);
    expect((await test.get("/v1/receipts/1'%20OR%201=1")).status).toBe(404);
  });
});

describe('GET /v1/status', () => {
  it('vraća poreske stope sa PFR-a po prodajnom mestu (samo za okruženje ključa)', async () => {
    const r = await test.get<{ environment: string; sales_points: { id: string; pfr: { ok: boolean; tax_rates: { label: string; rate_percent: string }[] } }[] }>('/v1/status');
    expect(r.status).toBe(200);
    expect(r.telo.environment).toBe('sandbox');
    expect(r.telo.sales_points.map((m) => m.id)).toEqual([t.sandboxMesto]);
    expect(r.telo.sales_points[0]?.pfr.ok).toBe(true);
    expect(r.telo.sales_points[0]?.pfr.tax_rates.map((s) => `${s.label}=${s.rate_percent}`)).toEqual(['Ђ=20.00', 'Е=10.00', 'А=0.00']);
    const jedno = await test.get<{ sales_points: unknown[] }>(`/v1/status?sales_point_id=${t.sandboxMesto}`);
    expect(jedno.telo.sales_points).toHaveLength(1);
    expect((await test.get(`/v1/status?sales_point_id=${t.produkcijaMesto}`)).status).toBe(404);
    expect((await test.get('/v1/status?sales_point_id=nije-uuid')).status).toBe(422);
  });

  it('kad PFR ne odgovara, status to javlja bez pada', async () => {
    pfr.ponasanje = 'nedostupan';
    try {
      const drugi = await napraviTenanta(db, 'status-pad');
      const r = await new Klijent(sandboxApi.url, drugi.testKljuc).get<{ sales_points: { pfr: { ok: boolean; error: string | null } }[] }>('/v1/status');
      expect(r.status).toBe(200);
      expect(r.telo.sales_points[0]?.pfr.ok).toBe(false);
      expect(r.telo.sales_points[0]?.pfr.error).toBeTruthy();
    } finally {
      pfr.ponasanje = 'ok';
    }
  });
});

describe('OpenAPI', () => {
  it('dokument je OpenAPI 3.1 sa svim rutama, Idempotency-Key zaglavljem i bearer šemom', async () => {
    const r = await new Klijent(sandboxApi.url).get<{
      openapi: string;
      paths: Record<string, Record<string, { parameters?: { name: string; required?: boolean }[]; requestBody?: unknown }>>;
      components: { securitySchemes: Record<string, unknown> };
    }>('/v1/openapi.json');
    expect(r.status).toBe(200);
    expect(r.telo.openapi).toBe('3.1.0');
    expect(Object.keys(r.telo.paths).sort()).toEqual([
      '/health',
      '/v1/advances',
      '/v1/advances/{chainId}/close',
      '/v1/advances/{chainId}/payments',
      '/v1/advances/{chainId}/refund',
      '/v1/receipts',
      '/v1/receipts/{id}',
      '/v1/receipts/{id}/accept',
      '/v1/receipts/{id}/cancel',
      '/v1/receipts/{id}/copy',
      '/v1/receipts/{id}/reject',
      '/v1/receipts/{id}/storno',
      '/v1/status',
    ]);
    for (const [putanja, rute] of Object.entries(r.telo.paths)) {
      // accept je uklonjena radnja (uvek 422): ništa ne upisuje.
      if (rute.post && !putanja.endsWith('/accept')) expect(rute.post.parameters?.find((p) => p.name === 'Idempotency-Key')?.required, putanja).toBe(true);
    }
    const post = r.telo.paths['/v1/receipts']?.post;
    expect(post?.parameters?.find((p) => p.name === 'Idempotency-Key')?.required).toBe(true);
    expect(post?.requestBody).toBeTruthy();
    expect(r.telo.components.securitySchemes).toHaveProperty('bearer');
  });
});
