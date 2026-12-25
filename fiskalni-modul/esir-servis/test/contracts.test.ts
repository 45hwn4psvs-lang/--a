// Ugovori jezgra posle e12e8f0: ključ prodaje, otkazivanje, refundacije iz dva procesa, pokušaji slanja, oporavak.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { kolicina, type ZapisRacuna } from '@e-most/fiskalno-jezgro';
import { Db } from '../src/db/db.js';
import { FiscalFactory } from '../src/fiskal/fiscal-factory.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import { PgOutbox } from '../src/ports/pg-outbox.js';
import type { OutboxDispatcher } from '../src/worker/outbox-dispatcher.js';
import type { RacunSaKopijomApi } from '../src/api/schemas.js';
import { WorkerService } from '../src/worker/worker.service.js';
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
  sqlstate,
  tajneZaTest,
  testConfig,
  tihiLog,
  type PokrenutApi,
  type Tenant,
} from './support/helpers.js';

const MIN = 60_000;
const KUPAC = { buyerId: '10:123456789' };

let dbA: Db;
let dbB: Db;
let pfr: FakePfr;
let sat: RucniSat;
let apiA: PokrenutApi;
let apiB: PokrenutApi;
let worker: WorkerService;
let zatvoriWorker: () => Promise<void>;
let t: Tenant;
let klijent: Klijent;
let drugiProces: Klijent;

beforeAll(async () => {
  dbA = new Db({ connectionString: APP_URL(), max: 10 });
  dbB = new Db({ connectionString: APP_URL(), max: 10 });
  pfr = new FakePfr();
  sat = new RucniSat();
  apiA = await pokreniApi({ db: dbA, http: pfr, sat });
  apiB = await pokreniApi({ db: dbB, http: pfr, sat });
  const w = await pokreniWorker({ db: dbA, http: pfr, sat });
  worker = w.worker;
  zatvoriWorker = w.zatvori;
  t = await napraviTenanta(dbA, 'ugovori');
  klijent = new Klijent(apiA.url, t.testKljuc);
  drugiProces = new Klijent(apiB.url, t.testKljuc);
  expect((await klijent.post('/v1/receipts', prodajaTelo(t.sandboxMesto), noviKljuc())).status).toBe(201); // keš stopa
});

afterAll(async () => {
  await zatvoriWorker();
  await apiA.zatvori();
  await apiB.zatvori();
  await dbA.zatvori();
  await dbB.zatvori();
});

const izdaj = async (p: Record<string, unknown> = {}, idem = noviKljuc()) => klijent.post<RacunSaKopijomApi>('/v1/receipts', prodajaTelo(t.sandboxMesto, p), idem);
const otkazi = <T = RacunSaKopijomApi>(id: string, k: Klijent = klijent) => k.post<T>(`/v1/receipts/${id}/cancel`, undefined, noviKljuc());
const fabrika = (db: Db): FiscalFactory => new FiscalFactory(db, pfr, tajneZaTest(), sat, tihiLog, testConfig(), () => undefined);
const refundacije = (originalniId: string): Promise<number> =>
  sirovo(OWNER_URL(), t.org, async (c) =>
    Number((await c.query(`SELECT count(*) FROM receipts WHERE original_id = $1 AND invoice_type <> 'Copy'`, [originalniId])).rows[0].count),
  );
const postovi = (): number => pfr.zahteviPoPutanji('POST', '/api/v3/invoices').length;

describe('refundacije iz dva procesa na istoj bazi', () => {
  it('dve instance FiscalService (uloga esir_app): istovremene refundacije daju tačno jedan račun', async () => {
    const uloga = await dbB.bezOrganizacije<{ current_user: string }>('SELECT current_user');
    expect(uloga[0]?.current_user).toBe('esir_app');
    for (let krug = 0; krug < 3; krug++) {
      const original = (await izdaj()).telo;
      const id = await interniId(t.org, original.id);
      const pre = postovi();
      pfr.kasnjenjeMs = krug * 40;
      const ishodi = await Promise.allSettled(
        [dbA, dbB].map((db) => fabrika(db).forOrg(t.org, 'sandbox').service.refundiraj(original.invoice_number as string, { kljuc: `${t.org}:${noviKljuc()}`, kupac: KUPAC })),
      );
      pfr.kasnjenjeMs = 0;
      expect(ishodi.filter((i) => i.status === 'fulfilled')).toHaveLength(1);
      expect(postovi() - pre).toBe(1);
      expect(await refundacije(id)).toBe(1);
    }
  });

  it('isto preko dva API procesa: jedan 201, drugi 409', async () => {
    const original = (await izdaj()).telo;
    const telo = { type: 'refund', reference: { original_invoice_number: original.invoice_number }, buyer: { id: KUPAC.buyerId } };
    const pre = postovi();
    pfr.kasnjenjeMs = 50;
    const odg = await Promise.all([klijent, drugiProces].map((k) => k.post('/v1/receipts', telo, noviKljuc())));
    pfr.kasnjenjeMs = 0;
    expect(odg.map((o) => o.status).sort()).toEqual([201, 409]);
    expect(postovi() - pre).toBe(1);
    expect(await refundacije(await interniId(t.org, original.id))).toBe(1);
  });

  it('brava u bazi: i mimo jezgra, druga refundacija se ne upisuje (nerazrešena ili preko količine)', async () => {
    const original = (await izdaj()).telo;
    const originalId = await interniId(t.org, original.id);
    const skladiste = new PgSkladiste(dbA, t.org);
    const osnova = (await skladiste.procitaj(originalId)) as ZapisRacuna;
    let n = 0;
    const refundacija = (kol: number, p: Partial<ZapisRacuna> = {}): ZapisRacuna => {
      const id = `${Date.now()}${++n}`;
      // bez `zahtev`, da ga worker u kasnijim testovima ne nastavi
      const { rezultat: _r, pokusajiSlanja: _p, zahtev: _z, ...o } = osnova;
      return {
        ...o,
        id,
        kljuc: `${t.org}:brava-${id}`,
        stanje: 'RECEIVED',
        transakcija: 'Refund',
        originalId,
        refundiraneStavke: [{ stavka: 0, kolicina: kolicina(kol) }],
        pokusaji: 0,
        verzija: 1,
        ...p,
      };
    };
    const ishodi = await Promise.allSettled([skladiste.sacuvaj(refundacija(1000)), new PgSkladiste(dbB, t.org).sacuvaj(refundacija(1000))]);
    expect(ishodi.filter((i) => i.status === 'fulfilled')).toHaveLength(1);
    expect(ishodi.find((i) => i.status === 'rejected')).toMatchObject({ reason: { kod: 'NEDOZVOLJENA_RADNJA' } });
    expect(await refundacije(originalId)).toBe(1);

    // prva je razrešena (odbijena ne zauzima količinu), pa sme druga, ali ne preko originalnih 2 komada
    await sirovoUpis(`UPDATE receipts SET state = 'OTKAZAN', payload = jsonb_set(payload, '{stanje}', '"OTKAZAN"') WHERE original_id = $1`, originalId);
    await expect(skladiste.sacuvaj(refundacija(3000))).rejects.toMatchObject({ kod: 'KOLICINA_PREKO_ORIGINALA' });
    await skladiste.sacuvaj(refundacija(2000));
  });

  it('lanac: dokument koji je drugi proces dodao se ne gubi', async () => {
    const skladiste = new PgSkladiste(dbA, t.org);
    const dok = (zapisId: string, ms: number) => ({ zapisId, vrsta: 'uplata' as const, pfrBroj: zapisId, vreme: new Date(ms), poOznaci: {}, placanja: [], stope: {} });
    const lanac = { id: 'lanac:L1', porudzbina: 'L1', fiskalnoMestoId: t.sandboxMesto, dokumenti: [dok('a', 1)], uvezen: false, razlozi: [] };
    await skladiste.sacuvajLanac(lanac);
    await skladiste.sacuvajLanac({ ...lanac, dokumenti: [dok('b', 2)] });
    expect((await skladiste.lanac('lanac:L1'))?.dokumenti.map((d) => d.zapisId)).toEqual(['a', 'b']);
  });
});

async function sirovoUpis(sql: string, parametar: string): Promise<void> {
  const vlasnik = new Db({ connectionString: OWNER_URL(), max: 1 });
  await vlasnik.uOrganizaciji(t.org, (tx) => tx.query(sql, [parametar]));
  await vlasnik.zatvori();
}

describe('ključ prodaje i deo', () => {
  it('ista porudžbina pod novim Idempotency-Key vraća postojeći račun; sa `deo` je nov', async () => {
    const porudzbina = { order_ref: `POR-${noviKljuc()}` };
    const prvi = await izdaj(porudzbina);
    const pre = postovi();
    const idem = noviKljuc();
    const drugi = await izdaj(porudzbina, idem);
    expect(drugi.status).toBe(200);
    expect(drugi.zaglavlja.get('idempotent-replayed')).toBe('true');
    expect(drugi.telo.id).toBe(prvi.telo.id);
    expect((await izdaj(porudzbina, idem)).telo.id).toBe(prvi.telo.id);
    expect(postovi()).toBe(pre);

    const paket = await izdaj({ ...porudzbina, deo: 'paket-2' });
    expect(paket.status).toBe(201);
    expect(paket.telo.id).not.toBe(prvi.telo.id);
  });

  it('istovremeno iz dva procesa, različiti ključevi: jedan POST', async () => {
    const telo = prodajaTelo(t.sandboxMesto, { order_ref: `POR-${noviKljuc()}` });
    const pre = postovi();
    pfr.kasnjenjeMs = 50;
    const odg = await Promise.all([klijent, drugiProces].map((k) => k.post<RacunSaKopijomApi>('/v1/receipts', telo, noviKljuc())));
    pfr.kasnjenjeMs = 0;
    expect(postovi() - pre).toBe(1);
    expect(new Set(odg.map((o) => o.telo.id)).size).toBe(1);
  });
});

describe('POST /v1/receipts/:id/cancel', () => {
  it('neizdat račun: tek posle mirovanja; posle toga status otkazan i prodaja je slobodna', async () => {
    const porudzbina = { order_ref: `POR-${noviKljuc()}` };
    const idem = noviKljuc();
    pfr.ponasanje = 'preopterecen';
    const r = await izdaj(porudzbina, idem);
    pfr.ponasanje = 'ok';
    expect(r.status).toBe(202);

    const rano = await otkazi<{ error: { code: string } }>(r.telo.id);
    expect(rano.status).toBe(409);
    expect(rano.telo.error.code).toBe('action_not_allowed');

    sat.napred(3 * MIN);
    const otkazan = await otkazi(r.telo.id);
    expect(otkazan.status).toBe(200);
    expect(otkazan.telo).toMatchObject({ id: r.telo.id, status: 'otkazan', state: 'failed', invoice_number: null });
    expect((await otkazi(r.telo.id)).status).toBe(200);

    const ponovljen = await izdaj(porudzbina, idem);
    expect(ponovljen.status).toBe(422);
    expect(ponovljen.telo).toMatchObject({ error: { code: 'receipt_cancelled' } });
    sat.napred(10 * MIN);
    await worker.obradiOrganizaciju(t.org);
    const z = await new PgSkladiste(dbA, t.org).procitaj(await interniId(t.org, r.telo.id));
    expect(z).toMatchObject({ stanje: 'OTKAZAN', pokusaji: 1 }); // otkazan se ne šalje

    const nov = await izdaj(porudzbina);
    expect(nov.status).toBe(201);
    expect(nov.telo.id).not.toBe(r.telo.id);
  });

  it('izdat ili nepoznat ishod: 409; tuđ ključ i okruženje: 404; bez Idempotency-Key: 400', async () => {
    const izdat = (await izdaj()).telo;
    expect((await otkazi(izdat.id)).status).toBe(409);
    expect((await otkazi(izdat.id, new Klijent(apiA.url, t.liveKljuc))).status).toBe(404);
    expect((await klijent.post(`/v1/receipts/${izdat.id}/cancel`, undefined)).status).toBe(400);
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const nepoznat = (await izdaj()).telo;
    pfr.ponasanje = 'ok';
    expect((await otkazi(nepoznat.id)).status).toBe(409);
  });
});

describe('zapis jezgra u bazi', () => {
  it('organizationId, deo i svi pokušaji su upisani; zapis se nalazi po svakom RequestId-u', async () => {
    pfr.ponasanje = 'preopterecen';
    const r = await izdaj({ deo: 'rata-1' });
    pfr.ponasanje = 'ok';
    sat.napred(10 * MIN);
    await worker.obradiOrganizaciju(t.org);
    const skladiste = new PgSkladiste(dbA, t.org);
    const id = await interniId(t.org, r.telo.id);
    const z = await skladiste.procitaj(id);
    expect(z).toMatchObject({ stanje: 'FISCALIZED', organizationId: t.org, deo: 'rata-1' });
    expect(z?.pokusajiSlanja).toHaveLength(2);
    expect(z?.pokusajiSlanja?.[0]?.pocetak).toBeInstanceOf(Date);
    expect((await skladiste.poKljucu(z?.kljuc as string))?.id).toBe(id);
    for (const p of z?.pokusajiSlanja ?? []) expect((await skladiste.poRequestId(p.requestId))?.id).toBe(id);
  });

  it('račun sa tuđim UID-om (requestedBy ≠ sales_points.jid) se ne prihvata', async () => {
    pfr.ponasanje = 'istek_posle_slanja_stiglo';
    pfr.uidNaRacunu = 'TUDJI001';
    const r = await izdaj();
    pfr.ponasanje = 'ok';
    pfr.uidNaRacunu = 'AB12CD34';
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);
    const posle = (await klijent.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo;
    expect(posle.status).toBe('outcome_unknown');
    expect(posle.reasons.map((x) => x.code)).toContain('tudji_racun');
  });
});

describe('oporavak i outbox', () => {
  it('izdat bez događaja: nedovrseni ga vraća, worker ga dopuni; isporučen događaj se ne objavljuje ponovo', async () => {
    const drugi = await napraviTenanta(dbA, 'oporavak');
    const skladiste = new PgSkladiste(dbA, drugi.org);
    const sad = sat.sad();
    const z: ZapisRacuna = {
      id: `${Date.now()}`,
      organizationId: drugi.org,
      kljuc: `${drugi.org}:pad`,
      hesTela: 'h',
      requestId: '1',
      provajder: 'emost',
      vrsta: 'Normal',
      transakcija: 'Sale',
      prodavnica: drugi.sandboxMesto,
      kanal: 'rucno',
      porudzbina: 'P',
      kasir: 'k',
      stanje: 'FISCALIZED',
      razlozi: [],
      pokusaji: 1,
      rezultat: { pfrBroj: 'PAD-1', brojac: '1/1ПП', sdcDateTime: sad, ukupno: 100 as never, porezi: [], verificationUrl: 'https://x.invalid', journal: 'j' },
      kreiran: sad,
      azuriran: sad,
      verzija: 1,
    };
    await skladiste.sacuvaj(z);
    expect((await skladiste.nedovrseni()).map((x) => x.id)).toEqual([z.id]);
    const saPoslom = async () => (await dbA.bezOrganizacije<{ esir_orgs_with_work: string }>('SELECT esir_orgs_with_work($1)', [sat.sad()])).map((o) => o.esir_orgs_with_work);
    expect(await saPoslom()).toContain(drugi.org);

    const ishod = await worker.obradiOrganizaciju(drugi.org);
    expect(ishod).toMatchObject({ oporavljeno: 1, isporuceno: 1 });
    expect(await skladiste.nedovrseni()).toEqual([]);
    expect(await saPoslom()).not.toContain(drugi.org);

    await new PgOutbox(dbA, drugi.org).objavi({ kljuc: 'PAD-1:racun.fiskalizovan', vrsta: 'racun.fiskalizovan', zapisId: z.id, porudzbina: 'P', stavke: [], razduziZalihe: false });
    expect((await worker.obradiOrganizaciju(drugi.org)).isporuceno).toBe(0);
    expect(await sqlstate(OWNER_URL(), drugi.org, 'DELETE FROM outbox')).toBe('ES003');
  });

  it('zaglavljen SUBMITTING (pad procesa) ide na proveru, ne na ponovno slanje', async () => {
    const drugi = await napraviTenanta(dbA, 'zaglavljen');
    const k = new Klijent(apiA.url, drugi.testKljuc);
    const prvi = await k.post('/v1/receipts', prodajaTelo(drugi.sandboxMesto), noviKljuc());
    expect(prvi.status).toBe(201);
    const skladiste = new PgSkladiste(dbA, drugi.org);
    const [izdat] = await skladiste.uStanju(['FISCALIZED']);
    const { rezultat: _r, ...o } = izdat as ZapisRacuna;
    const id = `${Date.now()}`;
    await skladiste.sacuvaj({ ...o, id, kljuc: `${drugi.org}:zaglavljen`, stanje: 'SUBMITTING', pokusajiSlanja: [{ broj: 1, requestId: '42', pocetak: sat.sad(), rokMs: 1000 }], verzija: 1 });
    const pre = postovi();
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(drugi.org);
    expect((await skladiste.procitaj(id))?.stanje).toBe('RECONCILING');
    expect(postovi()).toBe(pre);
  });

  it('worker obilazi i oporavlja odmah po startu', async () => {
    const bezOrganizacije = vi.fn(async () => []);
    const w = new WorkerService({ bezOrganizacije } as unknown as Db, fabrika(dbA), testConfig(), sat, tihiLog, {} as unknown as OutboxDispatcher, true);
    w.onModuleInit();
    await vi.waitFor(() => expect(bezOrganizacije).toHaveBeenCalledTimes(1));
    w.onApplicationShutdown();
  });
});
