import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db.js';
import { FakePfr } from './support/fake-pfr.js';
import { APP_URL, Klijent, napraviTenanta, noviKljuc, pokreniApi, prodajaTelo, sirovo, OWNER_URL, type PokrenutApi, type Tenant } from './support/helpers.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';

let db: Db;
let pfr: FakePfr;
let api: PokrenutApi;
let t: Tenant;
let klijent: Klijent;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 20 });
  pfr = new FakePfr();
  api = await pokreniApi({ db, http: pfr });
  t = await napraviTenanta(db, 'idem');
  klijent = new Klijent(api.url, t.testKljuc);
});

afterAll(async () => {
  await api.zatvori();
  await db.zatvori();
});

const brojRacuna = (org: string, kljuc: string): Promise<number> =>
  sirovo(OWNER_URL(), org, async (c) => Number((await c.query(`SELECT count(*) FROM receipts WHERE idem_key = $1`, [`${org}:${kljuc}`])).rows[0].count));

describe('Idempotency-Key', () => {
  it('je obavezan na POST (400) i mora imati ispravan oblik', async () => {
    const bez = await klijent.post('/v1/receipts', prodajaTelo(t.sandboxMesto));
    expect(bez.status).toBe(400);
    expect(bez.telo).toMatchObject({ error: { code: 'idempotency_key_required' } });
    const lose = await klijent.post('/v1/receipts', prodajaTelo(t.sandboxMesto), 'ima razmak');
    expect(lose.status).toBe(400);
    expect(lose.telo).toMatchObject({ error: { code: 'idempotency_key_invalid' } });
    expect(pfr.brojPostova).toBe(0);
  });

  it('isti ključ i isto telo daju isti račun, a PFR se zove jednom', async () => {
    const postovaPre = pfr.brojPostova;
    const kljuc = noviKljuc();
    const telo = prodajaTelo(t.sandboxMesto);
    const prvi = await klijent.post<RacunSaKopijomApi>('/v1/receipts', telo, kljuc);
    expect(prvi.status).toBe(201);
    expect(prvi.telo.status).toBe('issued');
    expect(prvi.zaglavlja.get('idempotent-replayed')).toBeNull();

    // isto telo, drugačiji redosled polja: i dalje isto telo
    const preuredjeno = Object.fromEntries(Object.entries(telo).reverse());
    const drugi = await klijent.post<RacunSaKopijomApi>('/v1/receipts', preuredjeno, kljuc);
    expect(drugi.status).toBe(200);
    expect(drugi.zaglavlja.get('idempotent-replayed')).toBe('true');
    expect(drugi.telo.id).toBe(prvi.telo.id);
    expect(drugi.telo.invoice_number).toBe(prvi.telo.invoice_number);
    expect(pfr.brojPostova - postovaPre).toBe(1);
    expect(await brojRacuna(t.org, kljuc)).toBe(1);
  });

  it('isti ključ sa drugim telom vraća 409 i ne dira PFR', async () => {
    const kljuc = noviKljuc();
    const prvi = await klijent.post('/v1/receipts', prodajaTelo(t.sandboxMesto), kljuc);
    expect(prvi.status).toBe(201);
    const postovaPre = pfr.brojPostova;
    const drugo = prodajaTelo(t.sandboxMesto, { cashier: 'Neko Drugi' });
    const r = await klijent.post('/v1/receipts', drugo, kljuc);
    expect(r.status).toBe(409);
    expect(r.telo).toMatchObject({ error: { code: 'idempotency_key_reused' } });
    expect(pfr.brojPostova).toBe(postovaPre);
    expect(await brojRacuna(t.org, kljuc)).toBe(1);
  });

  it('10 istovremenih zahteva sa istim ključem daju tačno jedan račun', async () => {
    pfr.kasnjenjeMs = 150; // da se zahtevi sigurno preklope
    try {
      const kljuc = noviKljuc();
      const telo = prodajaTelo(t.sandboxMesto);
      const postovaPre = pfr.brojPostova;
      const odgovori = await Promise.all(Array.from({ length: 10 }, () => klijent.post<RacunSaKopijomApi>('/v1/receipts', telo, kljuc)));

      expect(odgovori.map((o) => o.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
      const ids = new Set(odgovori.map((o) => o.telo.id));
      expect(ids.size).toBe(1);
      expect(new Set(odgovori.map((o) => o.telo.invoice_number)).size).toBe(1);
      expect(odgovori.every((o) => o.telo.status === 'issued')).toBe(true);
      expect(odgovori.filter((o) => o.zaglavlja.get('idempotent-replayed') === 'true')).toHaveLength(9);
      // jedan POST ka PFR-u (plus GET /status za stope) i jedan red u bazi
      expect(pfr.brojPostova - postovaPre).toBe(1);
      expect(await brojRacuna(t.org, kljuc)).toBe(1);
    } finally {
      pfr.kasnjenjeMs = 0;
    }
  });

  it('10 istovremenih zahteva sa istim ključem i RAZLIČITIM telima: jedan pobeđuje, ostali 409', async () => {
    pfr.kasnjenjeMs = 100;
    try {
      const kljuc = noviKljuc();
      const odgovori = await Promise.all(
        Array.from({ length: 10 }, (_, i) => klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, { cashier: `Kasir ${i}` }), kljuc)),
      );
      const statusi = odgovori.map((o) => o.status);
      expect(statusi.filter((s) => s === 201)).toHaveLength(1);
      expect(statusi.filter((s) => s === 409)).toHaveLength(9);
      expect(await brojRacuna(t.org, kljuc)).toBe(1);
    } finally {
      pfr.kasnjenjeMs = 0;
    }
  });

  it('različiti ključevi prave različite račune; isti ključ u drugoj organizaciji je drugi račun', async () => {
    const drugi = await napraviTenanta(db, 'idem-druga');
    const klijentB = new Klijent(api.url, drugi.testKljuc);
    const kljuc = noviKljuc();
    const a = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), kljuc);
    const b = await klijentB.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(drugi.sandboxMesto), kljuc);
    const c = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    expect([a.status, b.status, c.status]).toEqual([201, 201, 201]);
    expect(new Set([a.telo.id, b.telo.id, c.telo.id]).size).toBe(3);
  });

  it('neispravan zahtev ne troši ključ: ispravljen zahtev sa istim ključem prolazi', async () => {
    const kljuc = noviKljuc();
    const lose = prodajaTelo(t.sandboxMesto, { payments: [{ method: 'card', amount: '1.00' }] });
    const r1 = await klijent.post('/v1/receipts', lose, kljuc);
    expect(r1.status).toBe(422);
    expect(r1.telo).toMatchObject({ error: { code: 'payment_mismatch' } });
    const r2 = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), kljuc);
    expect(r2.status).toBe(201);
  });

  it('račun koji čeka (PFR nedostupan) se ponovljenim zahtevom ne šalje drugi put', async () => {
    const kljuc = noviKljuc();
    pfr.ponasanje = 'preopterecen';
    try {
      const prvi = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), kljuc);
      expect(prvi.status).toBe(202);
      expect(prvi.telo.status).toBe('processing');
      expect(prvi.telo.state).toBe('sent');
      const postovaPre = pfr.brojPostova;
      pfr.ponasanje = 'ok';
      const drugi = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), kljuc);
      expect(drugi.telo.id).toBe(prvi.telo.id);
      expect(drugi.status).toBe(202);
      expect(pfr.brojPostova).toBe(postovaPre); // slanje ponavlja samo worker
    } finally {
      pfr.ponasanje = 'ok';
    }
  });
});
