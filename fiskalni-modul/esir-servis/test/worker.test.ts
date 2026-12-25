import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MemorijskeTajne } from '@e-most/fiskalno-jezgro/testing';
import { Db } from '../src/db/db.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import type { DogadjajZaIsporuku, OutboxSink } from '../src/worker/outbox-sink.js';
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
  tajneZaTest,
  type PokrenutApi,
  type Tenant,
} from './support/helpers.js';

const MIN = 60_000;

class SnimacSink implements OutboxSink {
  primljeno: DogadjajZaIsporuku[] = [];
  padaj = false;
  async dostavi(d: DogadjajZaIsporuku): Promise<void> {
    if (this.padaj) throw new Error('prijemnik nedostupan');
    this.primljeno.push(d);
  }
}

let db: Db;
let pfr: FakePfr;
let sat: RucniSat;
let sink: SnimacSink;
let tajne: MemorijskeTajne;
let api: PokrenutApi;
let worker: WorkerService;
let zatvoriWorker: () => Promise<void>;
let t: Tenant;
let klijent: Klijent;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 20 });
  pfr = new FakePfr();
  sat = new RucniSat();
  sink = new SnimacSink();
  tajne = tajneZaTest() as MemorijskeTajne;
  api = await pokreniApi({ db, http: pfr, sat, tajne });
  const w = await pokreniWorker({ db, http: pfr, sat, tajne, sink });
  worker = w.worker;
  zatvoriWorker = w.zatvori;
  t = await napraviTenanta(db, 'worker');
  klijent = new Klijent(api.url, t.testKljuc);
  // Prvi račun puni keš poreskih stopa: bez stopa jezgro račun ne priprema (to je slučaj za pregled, ne za ponovni pokušaj).
  expect((await klijent.post('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc())).status).toBe(201);
});

afterAll(async () => {
  await zatvoriWorker();
  await api.zatvori();
  await db.zatvori();
});

const requestIdovi = (): string[] => pfr.zahteviPoPutanji('POST', '/api/v3/invoices').map((z) => z.zaglavlja.RequestId ?? '');
/** RequestId-evi svih pokušaja zapisa sa javnim id-em (javni id je UUID servera, a RequestId pravi jezgro). */
const requestIdoviZa = async (javniId: string): Promise<string[]> => {
  const r = await sirovo(OWNER_URL(), t.org, (c) => c.query<{ attempt_request_ids: string[] }>('SELECT attempt_request_ids FROM receipts WHERE public_id = $1', [javniId]));
  return r.rows[0]?.attempt_request_ids ?? [];
};
/** Slanja jednog računa; ostali računi na čekanju iz drugih testova ne smetaju. */
const slanja = async (javniId: string): Promise<string[]> => {
  const ids = await requestIdoviZa(javniId);
  return requestIdovi().filter((x) => ids.includes(x));
};

describe('worker: ponovno slanje', () => {
  it('PFR preopterećen (429): račun čeka, worker ga kasnije šalje NOVIM RequestId-em i izdaje; svi su upisani', async () => {
    pfr.ponasanje = 'preopterecen';
    const r = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'ok';
    expect(r.status).toBe(202);
    expect(r.telo.status).toBe('processing');
    expect(await slanja(r.telo.id)).toHaveLength(1);

    sat.napred(10 * MIN); // preko odlaganja i mirovanja, a ispod ograničenja starosti
    const ishod = await worker.obradiOrganizaciju(t.org);
    expect(ishod.izdato).toBe(1);

    const posle = await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`);
    expect(posle.telo).toMatchObject({ status: 'issued', state: 'fiscalized' });
    expect(posle.telo.invoice_number).toMatch(/^FAKE0001-/);
    const poslati = await slanja(r.telo.id);
    expect(poslati).toHaveLength(2);
    expect(new Set(poslati).size).toBe(2);
    expect(pfr.brojIzdatih).toBeGreaterThan(0);
  });

  it('veza nije uspostavljena (pre slanja): ponovo se šalje', async () => {
    pfr.ponasanje = 'istek_pre_slanja';
    const r = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'ok';
    expect(r.status).toBe(202);
    sat.napred(10 * MIN);
    await worker.obradiOrganizaciju(t.org);
    expect((await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo.status).toBe('issued');
  });

  it('PFR preopterećen i dalje: račun ostaje na čekanju, a broj pokušaja raste', async () => {
    pfr.ponasanje = 'preopterecen';
    const r = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    sat.napred(10 * MIN);
    const probe = requestIdovi().length;
    await worker.obradiOrganizaciju(t.org);
    expect(requestIdovi().length).toBe(probe + 1); // pokušao je ponovo i opet nije uspeo
    pfr.ponasanje = 'ok';
    const g = await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`);
    expect(g.telo.status).toBe('processing');
    expect(g.telo.state).toBe('sent');
  });
});

describe('worker: nepoznat ishod (isteklo posle slanja)', () => {
  it('PFR je račun primio: posle perioda mirovanja provera ga nalazi, bez drugog POST-a', async () => {
    pfr.ponasanje = 'istek_posle_slanja_stiglo';
    const r = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'ok';
    expect(r.status).toBe(202);
    expect(r.telo.status).toBe('outcome_unknown');
    expect(await slanja(r.telo.id)).toHaveLength(1);

    // u periodu mirovanja ništa se ne proverava i ne šalje
    const getovi = pfr.zahteviPoPutanji('GET', '/api/v3/invoices/').length;
    sat.napred(30_000);
    const rano = await worker.obradiOrganizaciju(t.org);
    expect(rano.proveraKodPU).toBe(0);
    expect(pfr.zahteviPoPutanji('GET', '/api/v3/invoices/').length).toBe(getovi);
    expect((await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo.status).toBe('outcome_unknown');

    sat.napred(3 * MIN);
    const kasno = await worker.obradiOrganizaciju(t.org);
    expect(kasno.proveraKodPU).toBeGreaterThanOrEqual(1);
    const posle = await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`);
    expect(posle.telo.status).toBe('issued');
    expect(posle.telo.invoice_number).toMatch(/^FAKE0001-/);
    expect(await slanja(r.telo.id)).toHaveLength(1); // nije poslato drugi put
  });

  it('PFR računa nema: posle dve provere (telo null) šalje se jednom, novim RequestId-em', async () => {
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const r = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'ok';
    expect(r.telo.status).toBe('outcome_unknown');

    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);
    expect(await slanja(r.telo.id)).toHaveLength(1); // jedno „ne postoji“ nije dovoljno
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);

    const posle = await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`);
    expect(posle.telo.status).toBe('issued');
    expect(await slanja(r.telo.id)).toHaveLength(2); // prvo slanje (isteklo) i jedno ponovljeno
    // tačno jedan račun u PFR-u za sve pokušaje
    expect((await requestIdoviZa(r.telo.id)).flatMap((id) => pfr.racuni.get(id) ?? [])).toHaveLength(1);
  });

  it('ponovljeni obilasci ne proveravaju češće od jednom po periodu mirovanja', async () => {
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const r = await klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'nedostupan'; // provera ne uspeva, račun ostaje nepoznat
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);
    const getovi = pfr.zahteviPoPutanji('GET', '/api/v3/invoices/').length;
    sat.napred(10_000);
    await worker.obradiOrganizaciju(t.org);
    await worker.obradiOrganizaciju(t.org);
    expect(pfr.zahteviPoPutanji('GET', '/api/v3/invoices/').length).toBe(getovi);
    pfr.ponasanje = 'ok';
    expect(r.status).toBe(202);
  });
});

describe('tajne', () => {
  it('sertifikat nedostupan: račun se prima (202), PFR se ne zove, a posle popravke worker izdaje', async () => {
    const drugi = await napraviTenanta(db, 'worker-tajne');
    const kk = new Klijent(api.url, drugi.testKljuc);
    expect((await kk.post('/v1/receipts', prodajaTelo(drugi.sandboxMesto), noviKljuc())).status).toBe(201); // keš stopa
    // sandbox mesto upućuje na referencu koje nema u sefu
    // referencu menja samo administrator baze, ne aplikacija (0005)
    const vlasnik = new Db({ connectionString: OWNER_URL(), max: 1 });
    await vlasnik.uOrganizaciji(drugi.org, (tx) => tx.query(`UPDATE sales_points SET secret_ref = 'nema-me' WHERE id = $1`, [drugi.sandboxMesto]));
    await vlasnik.zatvori();
    const k = new Klijent(api.url, drugi.testKljuc);
    const pre = pfr.brojPostova;
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(drugi.sandboxMesto), noviKljuc());
    expect(r.status).toBe(202);
    expect(r.telo.status).toBe('processing');
    expect(pfr.brojPostova).toBe(pre);
    expect(JSON.stringify(r.telo)).not.toMatch(/nema-me|LAZN/);

    tajne.postavi('nema-me', { pfx: new Uint8Array([9]), lozinka: 'LAZNA-LOZINKA-3', pak: 'LAZNI-PAK-3' });
    sat.napred(10 * MIN);
    await worker.obradiOrganizaciju(drugi.org);
    expect((await k.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo.status).toBe('issued');
    const poslat = pfr.zahteviPoPutanji('POST', '/api/v3/invoices').at(-1);
    expect(poslat?.zaglavlja.PAC).toBe('LAZNI-PAK-3'); // PAC iz sefa ide u zaglavlje
    expect(poslat?.tls?.lozinka).toBe('LAZNA-LOZINKA-3');
  });

  it('tajne i PAC nikad ne dospevaju u odgovore API-ja', async () => {
    const r = await klijent.post('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc());
    const tekst = JSON.stringify(r.telo);
    expect(tekst).not.toMatch(/LAZNI-PAK|LAZNA-LOZINKA|PAC/);
  });
});

describe('outbox', () => {
  it('izdat račun proizvodi događaj koji worker isporučuje tačno jednom', async () => {
    const drugi = await napraviTenanta(db, 'worker-outbox');
    const k = new Klijent(api.url, drugi.testKljuc);
    const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(drugi.sandboxMesto), noviKljuc());
    expect(r.telo.status).toBe('issued');
    const redovi = await sirovo(OWNER_URL(), drugi.org, (c) => c.query<{ processed_at: Date | null; kind: string }>('SELECT processed_at, kind FROM outbox'));
    expect(redovi.rowCount).toBeGreaterThan(0);
    expect(redovi.rows.every((x) => x.processed_at === null)).toBe(true);

    const ishod = await worker.obradiOrganizaciju(drugi.org);
    expect(ishod.isporuceno).toBe(redovi.rowCount);
    const moji = sink.primljeno.filter((d) => d.organizationId === drugi.org);
    expect(moji).toHaveLength(redovi.rowCount as number);
    expect(moji[0]?.vrsta).toBe(redovi.rows[0]?.kind);

    const drugiPut = await worker.obradiOrganizaciju(drugi.org);
    expect(drugiPut.isporuceno).toBe(0);
    expect(sink.primljeno.filter((d) => d.organizationId === drugi.org)).toHaveLength(moji.length);
  });

  it('neuspela isporuka se odlaže i ponavlja kasnije (rastući razmak)', async () => {
    const drugi = await napraviTenanta(db, 'worker-outbox-pad');
    const k = new Klijent(api.url, drugi.testKljuc);
    await k.post('/v1/receipts', prodajaTelo(drugi.sandboxMesto), noviKljuc());
    sink.padaj = true;
    const prvi = await worker.obradiOrganizaciju(drugi.org);
    expect(prvi.neuspesno).toBeGreaterThan(0);
    expect(prvi.isporuceno).toBe(0);
    const red = await sirovo(OWNER_URL(), drugi.org, (c) => c.query<{ attempts: number; last_error: string | null; available_at: Date }>('SELECT attempts, last_error, available_at FROM outbox'));
    expect(red.rows[0]?.attempts).toBe(1);
    expect(red.rows[0]?.last_error).toBe('Error');
    expect(red.rows[0]?.available_at.getTime()).toBeGreaterThan(sat.sad().getTime());

    // odmah posle: još nije vreme
    const rano = await worker.obradiOrganizaciju(drugi.org);
    expect(rano.neuspesno + rano.isporuceno).toBe(0);

    sink.padaj = false;
    sat.napred(2 * MIN);
    const kasno = await worker.obradiOrganizaciju(drugi.org);
    expect(kasno.isporuceno).toBeGreaterThan(0);
  });

  it('organizacije sa poslom se nalaze preko SECURITY DEFINER funkcije, bez prava čitanja tuđih tabela', async () => {
    const drugi = await napraviTenanta(db, 'worker-posao');
    const k = new Klijent(api.url, drugi.testKljuc);
    await k.post('/v1/receipts', prodajaTelo(drugi.sandboxMesto), noviKljuc());
    const orgs = await db.bezOrganizacije<{ esir_orgs_with_work: string }>('SELECT esir_orgs_with_work($1)', [sat.sad()]);
    expect(orgs.map((o) => o.esir_orgs_with_work)).toContain(drugi.org);
  });
});
