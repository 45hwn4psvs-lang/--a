// Avansni lanac, kopija, storno, refundacije predračuna i obuke, kupac, plaćanja, ESIR broj i odluke operatera.
// Sve ide kroz API i pravi PostgreSQL pod ulogom esir_app; PFR je lažni.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db.js';
import type { AvansApi, RacunSaKopijomApi, ZatvaranjeApi } from '../src/api/schemas.js';
import { ucitajConfig } from '../src/config.js';
import { napraviApiKljuc } from '../src/tenancy/provisioning.js';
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
  type Odgovor,
  type PokrenutApi,
  type Tenant,
} from './support/helpers.js';

const ESIR = 'IB-TEST-01/1.0.0';
const RESENJE = { broj: '123-45/2027', ibEsir: 'IB-TEST-01', verzija: '1.0.0' };
const KUPAC = { id: '10:123456789' };
const MIN = 60_000;

type Greska = { error: { code: string; details?: Record<string, unknown> } };
type PoslatRacun = {
  invoiceType: string;
  transactionType: string;
  invoiceNumber?: string;
  buyerId?: string;
  buyerCostCenterId?: string;
  referentDocumentNumber?: string;
  dateAndTimeOfIssue?: string;
  payment: { amount: number; paymentType: number }[];
  items: { name: string; gtin?: string; totalAmount: number; labels: string[] }[];
};

let db: Db;
let pfr: FakePfr;
let sat: RucniSat;
let api: PokrenutApi;
let bezEsira: PokrenutApi;
let worker: WorkerService;
let zatvoriWorker: () => Promise<void>;
let t: Tenant;
let test: Klijent;
let live: Klijent;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 20 });
  pfr = new FakePfr();
  sat = new RucniSat();
  const config = { resenjePU: RESENJE, esirBroj: ESIR };
  api = await pokreniApi({ db, http: pfr, sat, config });
  bezEsira = await pokreniApi({ db, http: pfr, sat, config: { esirBroj: undefined, resenjePU: RESENJE } });
  const w = await pokreniWorker({ db, http: pfr, sat, config });
  worker = w.worker;
  zatvoriWorker = w.zatvori;
  t = await napraviTenanta(db, 'operacije');
  test = new Klijent(api.url, t.testKljuc);
  live = new Klijent(api.url, t.liveKljuc);
});

afterAll(async () => {
  await zatvoriWorker();
  await api.zatvori();
  await bezEsira.zatvori();
  await db.zatvori();
});

const poslati = (): PoslatRacun[] => pfr.zahteviPoPutanji('POST', '/api/v3/invoices').map((z) => JSON.parse(z.telo ?? '{}') as PoslatRacun);
const zadnji = (): PoslatRacun => poslati().at(-1) as PoslatRacun;
const brojPostova = (): number => poslati().length;

/** POST pa isti POST istim ključem: isti ishod, bez ijednog novog slanja PFR-u. */
async function saPonavljanjem<T>(k: Klijent, putanja: string, telo: unknown, status = 201): Promise<Odgovor<T>> {
  const kljuc = noviKljuc();
  const prvi = await k.post<T>(putanja, telo, kljuc);
  expect([prvi.status, prvi.telo], putanja).toMatchObject([status, {}]);
  const pre = brojPostova();
  const ponovo = await k.post<T>(putanja, telo, kljuc);
  expect([ponovo.status, ponovo.zaglavlja.get('idempotent-replayed')], putanja).toEqual([status === 201 ? 200 : status, 'true']);
  expect(ponovo.telo, putanja).toEqual(prvi.telo);
  expect(brojPostova()).toBe(pre);
  return prvi;
}

const uplata = (iznos: string, p: Record<string, unknown> = {}): Record<string, unknown> => ({
  cashier: 'Jelena Marković',
  specification: [{ tax_category: 'S20', amount: iznos }],
  payments: [{ method: 'wire_transfer', amount: iznos }],
  ...p,
});
const otvaranje = (mesto: string, order_ref: string, iznos: string, p: Record<string, unknown> = {}) => uplata(iznos, { sales_point_id: mesto, order_ref, ...p });

const roba = (p: Record<string, unknown> = {}): Record<string, unknown> => ({
  cashier: 'Jelena Marković',
  items: [
    { name: 'Tapeta kom', quantity: '2', unit_price: '14500.00', tax_category: 'S20', gtin: '8600000000017' },
    { name: 'Knjiga kom', quantity: '1', unit_price: '2200.00', tax_category: 'S10' },
  ],
  payments: [
    { method: 'wire_transfer', amount: '16100.00' },
    { method: 'card', amount: '15100.00' },
  ],
  ...p,
});

const prodaja = (mesto: string, p: Record<string, unknown> = {}) => prodajaTelo(mesto, { order_ref: noviKljuc(), ...p });
const izdaj = async (k: Klijent, p: Record<string, unknown> = {}): Promise<RacunSaKopijomApi> => {
  const r = await k.post<RacunSaKopijomApi>('/v1/receipts', prodaja(k === live ? t.produkcijaMesto : t.sandboxMesto, p), noviKljuc());
  expect([r.status, r.telo]).toMatchObject([201, { status: 'issued' }]);
  return r.telo;
};

describe('avansni lanac AP → AP → AR → PP', () => {
  it('iznosi, poreske oznake, reference, ESIR broj i vreme; svaki korak je idempotentan', async () => {
    const pre = brojPostova();
    const order_ref = `WEB-${noviKljuc()}`;
    const juce = new Date(sat.sad().getTime() - 26 * 60 * MIN).toISOString();

    const ap1 = (await saPonavljanjem<AvansApi>(live, '/v1/advances', otvaranje(t.produkcijaMesto, order_ref, '10000.00', { buyer: KUPAC, paid_at: juce, order_total: '31200.00' }))).telo;
    expect(ap1).toMatchObject({ type: 'advance', transaction: 'sale', total: '10000.00', esir_number: ESIR, flags: [] });
    expect(ap1.items).toMatchObject([{ name: '10: Аванс', total: '10000.00', tax_labels: ['Ђ'] }]);
    expect(ap1.chain).toMatchObject({ order_ref, state: 'open', paid_total: '10000.00', remaining_total: '10000.00', order_total: '31200.00' });
    expect(zadnji()).toMatchObject({ invoiceType: 'Advance', transactionType: 'Sale', invoiceNumber: ESIR });
    expect(zadnji().dateAndTimeOfIssue).toBeTruthy();
    const put = `/v1/advances/${ap1.chain.id}`;

    const ap2 = (
      await saPonavljanjem<AvansApi>(live, `${put}/payments`, {
        cashier: 'Jelena Marković',
        specification: [
          { tax_category: 'S20', amount: '5000.00' },
          { tax_category: 'S10', amount: '1100.00' },
        ],
        payments: [{ method: 'cash', amount: '6200.00', change: '100.00' }],
      })
    ).telo;
    expect(ap2).toMatchObject({ total: '6100.00', change: '100.00', payments: [{ method: 'cash', amount: '6100.00' }] });
    expect(ap2.chain).toMatchObject({ paid_total: '16100.00', remaining_total: '16100.00', state: 'open' });
    expect(zadnji().dateAndTimeOfIssue).toBeUndefined();

    const ostatak = { expected_total: '31200.00', payments: [{ method: 'wire_transfer', amount: '15100.00' }] };
    const pp = (await saPonavljanjem<ZatvaranjeApi>(live, `${put}/close`, roba(ostatak))).telo;
    // PU: „Плаћено авансом“, „ПДВ на аванс“, „Преостало за плаћање“; PFR dobija samo ostatak.
    expect(pp.final_receipt?.advance).toEqual({ paid: '16100.00', vat: '2600.00', remaining: '0.00' });
    expect(pp.final_receipt?.payments).toEqual([{ method: 'wire_transfer', amount: '15100.00' }]);
    expect(pp.advance_refund).toMatchObject({ type: 'refund', fiscal_type: 'Advance', total: '16100.00', reference_invoice_number: ap2.invoice_number });
    expect(pp.advance_refund?.tax_items).toEqual([
      { label: 'Ђ', rate_percent: '20.00', tax_amount: '2500.00' },
      { label: 'Е', rate_percent: '10.00', tax_amount: '100.00' },
    ]);
    expect(pp.final_receipt).toMatchObject({ type: 'normal', transaction: 'sale', total: '31200.00', reference_invoice_number: pp.advance_refund?.invoice_number });
    expect(pp.chain).toMatchObject({ state: 'closed', final_sale_pending: false, remaining_total: '0.00' });
    expect(pp.chain.taxes).toEqual([
      { tax_label: 'Ђ', paid: '15000.00', used: '15000.00', refunded: '0.00', remaining: '0.00' },
      { tax_label: 'Е', paid: '1100.00', used: '1100.00', refunded: '0.00', remaining: '0.00' },
    ]);
    expect(pp.chain.documents.map((d) => [d.type, d.total])).toEqual([
      ['advance_sale', '10000.00'],
      ['advance_sale', '6100.00'],
      ['closing_refund', '16100.00'],
      ['final_sale', '31200.00'],
    ]);
    const lanac = poslati().slice(pre);
    expect(lanac.map((r) => `${r.invoiceType} ${r.transactionType}`)).toEqual(['Advance Sale', 'Advance Sale', 'Advance Refund', 'Normal Sale']);
    expect(lanac.map((r) => r.invoiceNumber)).toEqual([ESIR, ESIR, ESIR, ESIR]);
    expect(lanac[2]?.payment.reduce((s, p) => s + p.amount, 0)).toBe(16100);
    expect(lanac[3]?.items[0]?.gtin).toBe('8600000000017');
    expect(lanac[3]?.dateAndTimeOfIssue).toBeUndefined();

    // Zatvoren lanac ne prima ništa više.
    const jos = await live.post<Greska>(`${put}/payments`, uplata('1.00'), noviKljuc());
    expect([jos.status, jos.telo.error.code]).toEqual([409, 'advance_closed']);
    const opet = await live.post<Greska>(`${put}/close`, roba(), noviKljuc());
    expect(opet.status).toBe(409);
    expect(brojPostova()).toBe(pre + 4);
  });

  it('isti Idempotency-Key za drugi lanac ili drugo telo je 409; provere pre slanja', async () => {
    const order_ref = noviKljuc();
    const kljuc = noviKljuc();
    const telo = otvaranje(t.produkcijaMesto, order_ref, '500.00');
    const ap = await live.post<AvansApi>('/v1/advances', telo, kljuc);
    expect(ap.status).toBe(201);
    const pre = brojPostova();
    const drugoTelo = await live.post<Greska>('/v1/advances', otvaranje(t.produkcijaMesto, order_ref, '501.00'), kljuc);
    expect([drugoTelo.status, drugoTelo.telo.error.code]).toEqual([409, 'idempotency_key_reused']);
    const drugaPutanja = await live.post<Greska>(`/v1/advances/${ap.telo.chain.id}/payments`, uplata('500.00'), kljuc);
    expect([drugaPutanja.status, drugaPutanja.telo.error.code]).toEqual([409, 'idempotency_key_reused']);

    const kod = async (putanja: string, t2: unknown): Promise<[number, string]> => {
      const r = await live.post<Greska>(putanja, t2, noviKljuc());
      return [r.status, r.telo.error.code];
    };
    const put = `/v1/advances/${ap.telo.chain.id}`;
    expect(await kod(`${put}/payments`, uplata('10.00', { payments: [{ method: 'card', amount: '9.00' }] }))).toEqual([422, 'payment_mismatch']);
    expect(await kod(`${put}/payments`, uplata('10.00', { paid_at: new Date(sat.sad().getTime() + 60 * MIN).toISOString() }))).toEqual([422, 'invalid_paid_at']);
    expect(await kod(`${put}/payments`, uplata('10.00', { buyer: { id: KUPAC.id, cost_center_id: '20:1' } }))).toEqual([422, 'cost_center_not_allowed']);
    expect(await kod('/v1/advances', otvaranje(t.produkcijaMesto, order_ref, '700.00'))).toEqual([409, 'action_not_allowed']);
    expect(await kod('/v1/advances/adv_bmVtYQ/payments', uplata('10.00'))).toEqual([404, 'chain_not_found']);
    expect(await kod('/v1/advances/nesto/close', roba())).toEqual([404, 'chain_not_found']);
    for (const [p, ispravno] of [['/v1/advances', telo], [`${put}/payments`, uplata('1.00')], [`${put}/close`, roba()], [`${put}/refund`, { buyer: KUPAC }]] as const) {
      expect((await live.post(p, ispravno)).status, p).toBe(400);
    }
    expect(brojPostova()).toBe(pre);
  });

  it('povraćaj avansa: delimičan pa ceo ostatak, uz obaveznog kupca', async () => {
    const ap = (await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '3000.00'), noviKljuc())).telo;
    const put = `/v1/advances/${ap.chain.id}/refund`;
    expect((await live.post(put, {}, noviKljuc())).status).toBe(422);
    const previse = await live.post<Greska>(put, { buyer: KUPAC, specification: [{ tax_category: 'S20', amount: '3000.01' }] }, noviKljuc());
    expect([previse.status, previse.telo.error.code]).toEqual([422, 'specification_mismatch']);

    const deo = (await saPonavljanjem<AvansApi>(live, put, { buyer: KUPAC, specification: [{ tax_category: 'S20', amount: '1000.00' }] })).telo;
    expect(deo).toMatchObject({ type: 'refund', fiscal_type: 'Advance', total: '1000.00', reference_invoice_number: ap.invoice_number });
    expect(deo.chain).toMatchObject({ state: 'partially_closed', remaining_total: '2000.00' });
    expect(zadnji()).toMatchObject({ buyerId: KUPAC.id, invoiceNumber: ESIR });

    const ostatak = (await saPonavljanjem<AvansApi>(live, put, { buyer: KUPAC })).telo;
    expect(ostatak.total).toBe('2000.00');
    expect(ostatak.chain).toMatchObject({ state: 'closed', remaining_total: '0.00' });
    expect((await live.post(put, { buyer: KUPAC }, noviKljuc())).status).toBe(409);
  });

  // Plaćanja konačnog su samo ostatak posle avansa; kad avans pokriva sve, prazna.
  const paket = (iznos: string, p: Record<string, unknown> = {}, ostatak?: string) => ({
    cashier: 'Jelena',
    items: [{ name: 'Paket kom', quantity: '1', unit_price: iznos, tax_category: 'S20' }],
    payments: ostatak ? [{ method: 'wire_transfer', amount: ostatak }] : [],
    ...p,
  });

  it('isporuka u dva paketa; kasnije ponavljanje prvog zatvaranja vraća iste račune', async () => {
    const ap = (await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '3000.00'), noviKljuc())).telo;
    const put = `/v1/advances/${ap.chain.id}/close`;
    const kljuc = noviKljuc();
    const telo1 = paket('1000.00', { last: false, deo: 'paket-1' });
    const prvi = await live.post<ZatvaranjeApi>(put, telo1, kljuc);
    expect([prvi.status, prvi.telo.chain.state, prvi.telo.chain.remaining_total]).toEqual([201, 'partially_closed', '2000.00']);
    expect(prvi.telo.advance_refund?.total).toBe('1000.00');
    const drugi = await live.post<ZatvaranjeApi>(put, paket('2000.00', { deo: 'paket-2' }), noviKljuc());
    expect([drugi.status, drugi.telo.chain.state]).toEqual([201, 'closed']);

    const pre = brojPostova();
    const ponovo = await live.post<ZatvaranjeApi>(put, telo1, kljuc);
    expect([ponovo.status, ponovo.zaglavlja.get('idempotent-replayed')]).toEqual([200, 'true']);
    expect([ponovo.telo.advance_refund, ponovo.telo.final_receipt]).toEqual([prvi.telo.advance_refund, prvi.telo.final_receipt]);
    expect(brojPostova()).toBe(pre);
  });

  it('konačni koji ne pokriva avans se ne šalje, a ispravljen zahtev pod novim ključem prolazi', async () => {
    const ap = (await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '1000.00'), noviKljuc())).telo;
    const put = `/v1/advances/${ap.chain.id}/close`;
    const pre = brojPostova();
    const malo = await live.post<Greska>(put, paket('999.00'), noviKljuc());
    expect([malo.status, malo.telo.error.code]).toEqual([422, 'receipt_needs_review']);
    expect(brojPostova()).toBe(pre);
    const ceo = await live.post<Greska>(put, paket('1500.00', {}, '1500.00'), noviKljuc());
    expect([ceo.status, ceo.telo.error.code]).toEqual([422, 'payment_mismatch']);
    const dobro = await live.post<ZatvaranjeApi>(put, paket('1500.00', {}, '500.00'), noviKljuc());
    expect([dobro.status, dobro.telo.chain?.state], JSON.stringify(dobro.telo)).toEqual([201, 'closed']);
    expect(brojPostova()).toBe(pre + 2);
  });

  it('istovremena zatvaranja i povraćaji istog lanca: avans se refundira samo jednom', async () => {
    for (let krug = 0; krug < 3; krug++) {
      const ap = (await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '1000.00'), noviKljuc())).telo;
      const put = `/v1/advances/${ap.chain.id}`;
      const pre = brojPostova();
      const odgovori = await Promise.all([
        live.post(`${put}/close`, paket('1000.00'), noviKljuc()),
        live.post(`${put}/close`, paket('1000.00', { note: 'drugi' }), noviKljuc()),
        live.post(`${put}/refund`, { buyer: KUPAC }, noviKljuc()),
      ]);
      const refundacije = poslati().slice(pre).filter((r) => r.invoiceType === 'Advance' && r.transactionType === 'Refund');
      expect(refundacije, JSON.stringify(odgovori.map((o) => [o.status, o.telo]))).toHaveLength(1);
      expect(poslati().slice(pre).filter((r) => r.invoiceType === 'Normal').length).toBeLessThanOrEqual(1);
    }
  });

  it('refundacija avansa nepoznatog ishoda: konačni se ne šalje; isti ključ ga šalje posle provere', async () => {
    const ap = (await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '16100.00', { specification: [{ tax_category: 'S20', amount: '15000.00' }, { tax_category: 'S10', amount: '1100.00' }], payments: [{ method: 'wire_transfer', amount: '16100.00' }] }), noviKljuc())).telo;
    const put = `/v1/advances/${ap.chain.id}/close`;
    const kljuc = noviKljuc();
    pfr.ponasanjeZa = (r) => (r.invoiceType === 'Advance' && r.transactionType === 'Refund' ? 'istek_posle_slanja_stiglo' : undefined);
    const ostatak = { payments: [{ method: 'card', amount: '15100.00' }] };
    const prvi = await live.post<ZatvaranjeApi>(put, roba(ostatak), kljuc);
    pfr.ponasanjeZa = undefined;
    expect(prvi.status).toBe(202);
    expect(prvi.telo).toMatchObject({ advance_refund: { status: 'outcome_unknown' }, final_receipt: null });
    const pre = brojPostova();

    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);
    expect(brojPostova()).toBe(pre); // worker potvrđuje refundaciju, konačni šalje tek ponovljen zahtev

    const drugi = await live.post<ZatvaranjeApi>(put, roba(ostatak), kljuc);
    expect([drugi.status, drugi.zaglavlja.get('idempotent-replayed')]).toEqual([200, 'true']);
    expect(drugi.telo.final_receipt).toMatchObject({ status: 'issued', total: '31200.00', reference_invoice_number: drugi.telo.advance_refund?.invoice_number });
    expect(drugi.telo.chain).toMatchObject({ state: 'closed', final_sale_pending: false });
    expect(brojPostova()).toBe(pre + 1);
    const treci = await live.post<ZatvaranjeApi>(put, roba(ostatak), kljuc);
    expect(treci.telo).toEqual(drugi.telo);
    expect(brojPostova()).toBe(pre + 1);
  });

  it('PFR odbija konačni (preopterećen): lanac to pokazuje, a worker ga kasnije izda', async () => {
    const ap = (await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '1000.00'), noviKljuc())).telo;
    const telo = { cashier: 'Jelena', items: [{ name: 'Roba kom', quantity: '1', unit_price: '1000.00', tax_category: 'S20' }], payments: [] };
    pfr.ponasanjeZa = (r) => (r.invoiceType === 'Normal' ? 'preopterecen' : undefined);
    const r = await live.post<ZatvaranjeApi>(`/v1/advances/${ap.chain.id}/close`, telo, noviKljuc());
    pfr.ponasanjeZa = undefined;
    expect(r.status).toBe(202);
    expect(r.telo).toMatchObject({ advance_refund: { status: 'issued' }, final_receipt: { status: 'processing' }, chain: { final_sale_pending: true } });
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);
    const posle = await live.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.final_receipt?.id}`);
    expect(posle.telo).toMatchObject({ status: 'issued', reference_invoice_number: r.telo.advance_refund?.invoice_number, esir_number: ESIR });
  });

  it('test_ i live_ lanci iste porudžbine su odvojeni, i pri povraćaju', async () => {
    const order_ref = noviKljuc();
    const a = await test.post<AvansApi>('/v1/advances', otvaranje(t.sandboxMesto, order_ref, '800.00'), noviKljuc());
    expect(a.status).toBe(201);
    expect(a.telo.fiscal_type).toBe('Advance');
    const drugi = await live.post<Greska>(`/v1/advances/${a.telo.chain.id}/payments`, uplata('1.00'), noviKljuc());
    expect([drugi.status, drugi.telo.error.code]).toEqual([404, 'chain_not_found']);

    const b = await live.post<AvansApi>('/v1/advances', otvaranje(t.produkcijaMesto, order_ref, '900.00'), noviKljuc());
    expect(b.status).toBe(201);
    expect(b.telo.chain).toMatchObject({ id: a.telo.chain.id, paid_total: '900.00' });
    const vratiA = await test.post<AvansApi>(`/v1/advances/${a.telo.chain.id}/refund`, { buyer: KUPAC }, noviKljuc());
    const vratiB = await live.post<AvansApi>(`/v1/advances/${b.telo.chain.id}/refund`, { buyer: KUPAC }, noviKljuc());
    expect([vratiA.status, vratiA.telo.total, vratiA.telo.environment]).toEqual([201, '800.00', 'sandbox']);
    expect([vratiB.status, vratiB.telo.total, vratiB.telo.environment]).toEqual([201, '900.00', 'production']);
    expect(vratiB.telo.chain.documents).toHaveLength(2);
  });
});

describe('kopija', () => {
  it('kopija prodaje i kopija refundacije (upućuje na refundaciju); kopija kopije nije dozvoljena', async () => {
    const original = await izdaj(live);
    const k = (await saPonavljanjem<RacunSaKopijomApi>(live, `/v1/receipts/${original.id}/copy`, {})).telo;
    expect(k).toMatchObject({ type: 'copy', transaction: 'sale', reference_invoice_number: original.invoice_number, original_receipt_id: original.id });
    expect(zadnji()).toMatchObject({ invoiceType: 'Copy', invoiceNumber: ESIR, referentDocumentNumber: original.invoice_number });

    const refund = (await live.post<RacunSaKopijomApi>('/v1/receipts', { type: 'refund', reference: { original_invoice_number: original.invoice_number }, buyer: KUPAC }, noviKljuc())).telo;
    const kr = (await saPonavljanjem<RacunSaKopijomApi>(live, `/v1/receipts/${refund.id}/copy`, undefined)).telo;
    expect(kr).toMatchObject({ type: 'copy', transaction: 'refund', reference_invoice_number: refund.invoice_number, original_receipt_id: refund.id });

    const pre = brojPostova();
    for (const id of [k.id, kr.id]) {
      const r = await live.post<Greska>(`/v1/receipts/${id}/copy`, {}, noviKljuc());
      expect([r.status, r.telo.error.code]).toEqual([409, 'action_not_allowed']);
    }
    expect((await test.post(`/v1/receipts/${original.id}/copy`, {}, noviKljuc())).status).toBe(404);
    expect((await live.post(`/v1/receipts/${original.id}/copy`, {})).status).toBe(400);
    expect((await live.post(`/v1/receipts/${original.id}/copy`, { nesto: 1 }, noviKljuc())).status).toBe(422);
    expect(brojPostova()).toBe(pre);
  });
});

describe('storno', () => {
  it('puna refundacija sa PIB-om prodavca i razlogom, jednom', async () => {
    const original = await izdaj(live);
    const put = `/v1/receipts/${original.id}/storno`;
    expect((await live.post(put, {}, noviKljuc())).status).toBe(422);
    expect((await live.post(put, { reason: '  ' }, noviKljuc())).status).toBe(422);
    const s = (await saPonavljanjem<RacunSaKopijomApi>(live, put, { reason: 'Pogrešna porudžbina' })).telo;
    expect(s).toMatchObject({ type: 'refund', total: original.total, storno_reason: 'Pogrešna porudžbina', reference_invoice_number: original.invoice_number });
    expect(zadnji().buyerId).toMatch(/^10:\d{9}$/);
    const opet = await live.post<Greska>(put, { reason: 'Još jednom' }, noviKljuc());
    expect([opet.status, opet.telo.error.code]).toEqual([409, 'action_not_allowed']);
  });
});

describe('predračun i obuka: prodaja i refundacija', () => {
  const ref = (o: RacunSaKopijomApi) => ({ reference: { original_invoice_number: o.invoice_number }, buyer: KUPAC });

  it('predračun i njegova refundacija na produkciji; refund na predračun nije dozvoljen', async () => {
    const p = (await saPonavljanjem<RacunSaKopijomApi>(live, '/v1/receipts', prodaja(t.produkcijaMesto, { type: 'proforma' }))).telo;
    expect(p).toMatchObject({ type: 'proforma', fiscal_type: 'Proforma' });
    const obicna = await live.post<Greska>('/v1/receipts', { type: 'refund', ...ref(p) }, noviKljuc());
    expect([obicna.status, obicna.telo.error.code]).toEqual([409, 'action_not_allowed']);
    const r = (await saPonavljanjem<RacunSaKopijomApi>(live, '/v1/receipts', { type: 'proforma_refund', ...ref(p) })).telo;
    expect(r).toMatchObject({ type: 'refund', fiscal_type: 'Proforma', total: p.total, reference_invoice_number: p.invoice_number, original_receipt_id: p.id });
    expect(zadnji()).toMatchObject({ invoiceType: 'Proforma', transactionType: 'Refund', buyerId: KUPAC.id, referentDocumentNumber: p.invoice_number });
    const normalan = await izdaj(live);
    const pogresan = await live.post('/v1/receipts', { type: 'proforma_refund', ...ref(normalan) }, noviKljuc());
    expect(pogresan.status).toBe(409);
  });

  it('obuka i predračun na test_ ključu', async () => {
    for (const [tip, povrat] of [['training', 'training_refund'], ['proforma', 'proforma_refund']] as const) {
      const p = (await saPonavljanjem<RacunSaKopijomApi>(test, '/v1/receipts', prodaja(t.sandboxMesto, { type: tip }))).telo;
      const vrsta = tip === 'training' ? 'Training' : 'Proforma';
      expect(p.fiscal_type).toBe(vrsta);
      const r = (await saPonavljanjem<RacunSaKopijomApi>(test, '/v1/receipts', { type: povrat, ...ref(p) })).telo;
      expect(r).toMatchObject({ type: 'refund', fiscal_type: vrsta, total: p.total, reference_invoice_number: p.invoice_number });
      expect(zadnji()).toMatchObject({ invoiceType: vrsta, transactionType: 'Refund' });
    }
    const zivi = await izdaj(live);
    const nije = await live.post<Greska>('/v1/receipts', { type: 'training_refund', ...ref(zivi) }, noviKljuc());
    expect([nije.status, nije.telo.error.code]).toEqual([422, 'training_requires_test_key']);
  });
});

describe('kupac, GTIN i plaćanja', () => {
  it('ID kupca i opciono polje po šifarniku; polje samo na Promet Prodaji', async () => {
    const r = await izdaj(live, { buyer: { id: '12:123456789:54321', cost_center_id: '30:PPO-77' } });
    expect(r.buyer).toEqual({ id: '12:123456789:54321', cost_center_id: '30:PPO-77' });
    expect(zadnji()).toMatchObject({ buyerId: '12:123456789:54321', buyerCostCenterId: '30:PPO-77' });
    const k = (await live.post<RacunSaKopijomApi>(`/v1/receipts/${r.id}/copy`, {}, noviKljuc())).telo;
    expect(k.buyer).toEqual({ id: '12:123456789:54321', cost_center_id: null });
    expect(zadnji().buyerCostCenterId).toBeUndefined();

    const pre = brojPostova();
    const kod = async (p: Record<string, unknown>): Promise<[number, string]> => {
      const x = await live.post<Greska>('/v1/receipts', prodaja(t.produkcijaMesto, p), noviKljuc());
      return [x.status, x.telo.error.code];
    };
    expect(await kod({ buyer: { id: '99:123' } })).toEqual([422, 'invalid_buyer']);
    expect(await kod({ buyer: { id: '10:123' } })).toEqual([422, 'invalid_buyer']);
    expect(await kod({ buyer: { id: '16:123456' } })).toEqual([422, 'buyer_code_unsupported']);
    expect(await kod({ buyer: { id: '10:123456789', cost_center_id: '99:1' } })).toEqual([422, 'invalid_cost_center']);
    expect(await kod({ buyer: { id: '10:123456789', cost_center_id: '60:01012027_31012027' } })).toEqual([422, 'invalid_cost_center']);
    expect(await kod({ buyer: { id: '10:123456789', cost_center_id: '50:1234' } })).toEqual([422, 'invalid_cost_center']); // kartica: samo vaučer
    expect(await kod({ type: 'proforma', buyer: { id: '10:123456789', cost_center_id: '20:1' } })).toEqual([422, 'cost_center_not_allowed']);
    expect(await kod({ buyer: { cost_center_id: '20:1' } })).toEqual([422, 'validation_failed']);
    const refund = await live.post<Greska>(
      '/v1/receipts',
      { type: 'refund', reference: { original_invoice_number: r.invoice_number }, buyer: { id: '10:123456789', cost_center_id: '20:1' } },
      noviKljuc(),
    );
    expect(refund.telo.error.code).toBe('cost_center_not_allowed');
    expect(brojPostova()).toBe(pre);
    const kartica = await izdaj(live, { buyer: { id: '10:123456789', cost_center_id: '50:1234' }, payments: [{ method: 'voucher', amount: '30200.00' }] });
    expect(kartica.payments).toEqual([{ method: 'voucher', amount: '30200.00' }]);
  });

  it('svi načini plaćanja, kusur i GTIN', async () => {
    const nacini = ['cash', 'card', 'check', 'wire_transfer', 'voucher', 'mobile_money', 'other'];
    const r = await izdaj(live, {
      items: [{ name: 'Roba kom', quantity: '1', unit_price: '700.00', tax_category: 'S20', gtin: '8600000000017', sku: 'R-1' }],
      payments: nacini.map((method) => (method === 'cash' ? { method, amount: '500.00', change: '400.00' } : { method, amount: '100.00' })),
    });
    expect(r.payments).toHaveLength(7);
    expect(r.change).toBe('400.00');
    expect(r.items[0]).toMatchObject({ gtin: '8600000000017', sku: 'R-1' });
    expect(zadnji().payment.map((p) => p.paymentType).sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(zadnji().payment.find((p) => p.paymentType === 1)?.amount).toBe(100);
    expect(zadnji().items[0]?.gtin).toBe('8600000000017');

    const pre = brojPostova();
    for (const payments of [[{ method: 'card', amount: '30300.00', change: '100.00' }], [{ method: 'cash', amount: '1.00', change: '2.00' }]]) {
      const x = await live.post<Greska>('/v1/receipts', prodaja(t.produkcijaMesto, { payments }), noviKljuc());
      expect([x.status, x.telo.error.code]).toEqual([422, 'invalid_change']);
    }
    expect(brojPostova()).toBe(pre);
  });
});

describe('ESIR broj', () => {
  it('bez ESIR_IB i ESIR_VERZIJA live_ ne izdaje, a test_ izdaje uz jasnu oznaku', async () => {
    const zivi = new Klijent(bezEsira.url, t.liveKljuc);
    const probni = new Klijent(bezEsira.url, t.testKljuc);
    const pre = brojPostova();
    for (const [putanja, telo] of [
      ['/v1/receipts', prodaja(t.produkcijaMesto)],
      ['/v1/advances', otvaranje(t.produkcijaMesto, noviKljuc(), '100.00')],
    ] as const) {
      const r = await zivi.post<Greska>(putanja, telo, noviKljuc());
      expect([r.status, r.telo.error.code], putanja).toEqual([422, 'esir_number_not_configured']);
    }
    expect(brojPostova()).toBe(pre);

    const r = await probni.post<RacunSaKopijomApi>('/v1/receipts', prodaja(t.sandboxMesto), noviKljuc());
    expect(r.status).toBe(201);
    expect(r.telo).toMatchObject({ esir_number: null, flags: ['esir_number_missing'] });
    expect(zadnji().invoiceNumber).toBeUndefined();
    const status = await probni.get<{ service: { esir_number: string | null } }>('/v1/status');
    expect(status.telo.service.esir_number).toBeNull();
    // Broj se pamti uz račun: drugi proces sa drugim podešavanjem ga ne menja.
    const saBrojem = await izdaj(test);
    expect((await probni.get<RacunSaKopijomApi>(`/v1/receipts/${saBrojem.id}`)).telo.esir_number).toBe(ESIR);
  });

  it('podešavanje: oba polja, bez kose crte, u skladu sa rešenjem PU', () => {
    const osnova = { DATABASE_URL: 'postgres://x/y' };
    expect(ucitajConfig({ ...osnova, ESIR_IB: '80', ESIR_VERZIJA: '1.0.0' }).esirBroj).toBe('80/1.0.0');
    expect(() => ucitajConfig({ ...osnova, ESIR_IB: '80', ESIR_VERZIJA: '2.0.0' })).toThrow('ESIR_VERZIJA');
    expect(ucitajConfig({ ...osnova, ESIR_IB: '80', ESIR_VERZIJA: '2.0.0', ESIR_VERZIJA_IZRICITA: '1' }).esirBroj).toBe('80/2.0.0');
    expect(ucitajConfig(osnova).esirBroj).toBeUndefined();
    expect(() => ucitajConfig({ ...osnova, ESIR_IB: '80' })).toThrow();
    expect(() => ucitajConfig({ ...osnova, ESIR_IB: '8/0', ESIR_VERZIJA: '1' })).toThrow();
    const resenje = { ESIR_RESENJE_PU_BROJ: '1', ESIR_RESENJE_PU_IB: '81', ESIR_RESENJE_PU_VERZIJA: '2.0.0' };
    expect(() => ucitajConfig({ ...osnova, ...resenje, ESIR_IB: '80', ESIR_VERZIJA: '2.0.0', ESIR_VERZIJA_IZRICITA: '1' })).toThrow('rešenja PU');
  });
});

describe('odluke operatera', () => {
  /** Zapis čiji je račun kod PU pod tuđim UID-om: čeka odluku (tudji_racun). */
  async function cekaOdluku(): Promise<{ id: string; broj: string }> {
    pfr.ponasanje = 'istek_posle_slanja_stiglo';
    pfr.uidNaRacunu = 'TUDJI001';
    const r = await test.post<RacunSaKopijomApi>('/v1/receipts', prodaja(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'ok';
    pfr.uidNaRacunu = 'AB12CD34';
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org);
    const z = (await test.get<RacunSaKopijomApi>(`/v1/receipts/${r.telo.id}`)).telo;
    const broj = /FAKE0001-FAKE0001-\d+/.exec(z.reasons.find((x) => x.code === 'tudji_racun')?.detail ?? '')?.[0];
    expect(broj).toBeTruthy();
    return { id: z.id, broj: broj as string };
  }

  const dnevnik = async (javniId: string): Promise<string[]> => {
    const id = await interniId(t.org, javniId);
    return sirovo(OWNER_URL(), t.org, async (c) =>
      (await c.query<{ red: string }>(`SELECT event || ' ' || coalesce(detail, '') AS red FROM receipt_events WHERE receipt_id = $1 ORDER BY id`, [id])).rows.map((x) => x.red),
    );
  };

  it('accept više ne postoji: 422 manual_resolution_not_supported, zapis ostaje u proveri', async () => {
    const { id, broj } = await cekaOdluku();
    for (const telo of [{ operator: 'Petar', reason: 'Potvrđeno na portalu PU', invoice_number: broj }, { invoice_number: broj, issued_at: sat.sad().toISOString() }]) {
      const r = await test.post<Greska>(`/v1/receipts/${id}/accept`, telo, noviKljuc());
      expect([r.status, r.telo.error.code]).toEqual([422, 'manual_resolution_not_supported']);
    }
    const r = await test.post<Greska>(`/v1/receipts/${id}/reject`, { operator: 'Petar', reason: 'Tuđ račun' }, noviKljuc());
    expect([r.status, r.telo.error.code]).toEqual([409, 'action_not_allowed']);
    expect((await test.get<RacunSaKopijomApi>(`/v1/receipts/${id}`)).telo).toMatchObject({ status: 'outcome_unknown', invoice_number: null, operator_decision: null });
  });

  it('reject: posle dva „ne postoji“ zapis se otkazuje, a izdat račun se ne može odbaciti', async () => {
    pfr.ponasanje = 'istek_posle_slanja_nije_stiglo';
    const prvi = await test.post<RacunSaKopijomApi>('/v1/receipts', prodaja(t.sandboxMesto), noviKljuc());
    pfr.ponasanje = 'ok';
    const { id } = prvi.telo;
    const telo = { operator: 'Petar', reason: 'Nije stigao do PFR-a' };
    sat.napred(3 * MIN);
    await worker.obradiOrganizaciju(t.org); // „ne postoji“ (1)
    sat.napred(3 * MIN);
    const r = (await saPonavljanjem<RacunSaKopijomApi>(test, `/v1/receipts/${id}/reject`, telo, 200)).telo;
    expect(r).toMatchObject({ status: 'otkazan', invoice_number: null, operator_decision: { type: 'rejected' } });
    expect((await dnevnik(id)).some((x) => x.startsWith('operater_odbacio Petar'))).toBe(true);
    const izdat = await izdaj(test);
    expect((await test.post(`/v1/receipts/${izdat.id}/reject`, telo, noviKljuc())).status).toBe(409);
    const drugi = await napraviApiKljuc(db, t.org, { naziv: 'drugi', okruzenje: 'test' });
    expect((await new Klijent(api.url, drugi.kljuc).post(`/v1/receipts/${izdat.id}/reject`, {}, noviKljuc())).status).toBe(422);
  });
});
