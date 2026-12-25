import {
  para,
  parseDinari,
  parseKolicina,
  uDecimalni,
  uDecimalnuKolicinu,
  type VrstaPlacanja,
  type Placanje,
  type StanjeObrade,
  type StavkaRefundacije,
  type ZahtevZaRacun,
  type ZapisRacuna,
} from '@e-most/fiskalno-jezgro';
import { NACINI_PLACANJA } from '../fiskal/fiscal-factory.js';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';
import { ApiProblem } from './errors.js';
import type { ProdajaApi, RacunApi, RefundacijaApi } from './schemas.js';

const KANALI = { web: 'sajt', pos: 'pos', b2b: 'b2b', manual: 'rucno' } as const;

/** Količina × cena sa PDV-om, half-up na paru (isto kao jezgro; ovde samo za proveru zbira). */
function ukupnoStavke(kolicinaHiljaditih: number, cena: number): bigint {
  return (BigInt(kolicinaHiljaditih) * BigInt(cena) + 500n) / 1000n;
}

function dinari(tekst: string): number {
  return parseDinari(tekst);
}

/** Očekivani iznos računa iz stavki i popusta (pare). */
export function ocekivaniIznos(b: ProdajaApi): bigint {
  let zbir = 0n;
  for (const s of b.items) zbir += ukupnoStavke(parseKolicina(s.quantity), dinari(s.unit_price));
  const popust = b.discount ? BigInt(dinari(b.discount)) : 0n;
  if (popust > zbir) throw new ApiProblem(422, 'invalid_discount', 'Popust je veći od zbira stavki.');
  return zbir - popust;
}

export function placanjaPrimljena(placanja: ProdajaApi['payments']): bigint {
  let zbir = 0n;
  for (const p of placanja) zbir += BigInt(dinari(p.amount)) - BigInt(p.change ? dinari(p.change) : 0);
  return zbir;
}

/** Zahtev jezgra iz API tela. `vremeOdluke` je trenutak prvog prijema (čuva se uz Idempotency-Key). */
export function zahtevJezgra(b: ProdajaApi, kljuc: string, mestoId: string, vremeOdluke: Date, rezervnaPorudzbina: string): ZahtevZaRacun {
  const ocekivano = ocekivaniIznos(b);
  const primljeno = placanjaPrimljena(b.payments);
  if (b.expected_total !== undefined && BigInt(dinari(b.expected_total)) !== ocekivano) {
    throw new ApiProblem(422, 'total_mismatch', `Zbir stavki je ${uDecimalni(para(Number(ocekivano)))}, a očekivano je ${b.expected_total}.`);
  }
  if (primljeno !== ocekivano) {
    throw new ApiProblem(422, 'payment_mismatch', 'Zbir plaćanja (umanjen za kusur) mora biti jednak ukupnom iznosu računa.');
  }
  const z: ZahtevZaRacun = {
    kljucIdempotentnosti: kljuc,
    prodavnica: mestoId,
    kanal: KANALI[b.channel],
    porudzbina: b.order_ref ?? rezervnaPorudzbina,
    vremeOdluke,
    kasir: b.cashier,
    stavke: b.items.map((s) => ({
      naziv: s.name,
      kolicina: parseKolicina(s.quantity),
      cena: parseDinari(s.unit_price),
      pimOznaka: s.tax_category,
      ...(s.sku ? { sifra: s.sku } : {}),
      ...(s.gtin ? { gtin: s.gtin } : {}),
      ...(s.exemption_reason ? { osnovOslobodjenja: s.exemption_reason } : {}),
    })),
    placanja: b.payments.map((p) => ({
      naziv: p.method,
      iznos: parseDinari(p.amount),
      ...(p.change ? { kusur: parseDinari(p.change) } : {}),
    })),
    ocekivaniIznos: para(Number(ocekivano)),
  };
  if (b.location) z.lokacija = b.location;
  if (b.discount && dinari(b.discount) > 0) z.popust = parseDinari(b.discount);
  if (b.buyer) z.kupac = { buyerId: b.buyer.id, ...(b.buyer.cost_center_id ? { buyerCostCenterId: b.buyer.cost_center_id } : {}) };
  if (b.note) z.napomena = b.note;
  if (b.deo) z.deo = b.deo;
  return z;
}

export function stavkeRefundacijeIzTela(b: RefundacijaApi): StavkaRefundacije[] | undefined {
  return b.items?.map((s) => ({ stavka: s.index, kolicina: parseKolicina(s.quantity) }));
}

export function placanjaRefundacijeIzTela(b: RefundacijaApi): Placanje[] | undefined {
  return b.payments?.map((p) => ({ vrsta: NACINI_PLACANJA[p.method] as VrstaPlacanja, iznos: parseDinari(p.amount) }));
}

// ───────── zapis jezgra → odgovor ─────────

const TIP: Record<ZapisRacuna['vrsta'], RacunApi['type']> = {
  Normal: 'normal',
  Training: 'training',
  Proforma: 'proforma',
  Copy: 'copy',
  Advance: 'advance',
};

export function statusIzStanja(s: StanjeObrade): RacunApi['status'] {
  switch (s) {
    case 'FISCALIZED':
      return 'issued';
    case 'REJECTED':
      return 'rejected';
    case 'OUTCOME_UNKNOWN':
    case 'RECONCILING':
      return 'outcome_unknown';
    case 'ZA_PREGLED':
      return 'needs_review';
    case 'OTKAZAN':
      return 'otkazan';
    case 'RECEIVED':
    case 'SUBMITTING':
    case 'NOT_FISCALIZED':
      return 'processing';
  }
}

/** Spoljna stanja po ADR 0001 (d): created → sent → fiscalized | failed | unknown. */
export function spoljnoStanje(s: StanjeObrade): RacunApi['state'] {
  switch (s) {
    case 'RECEIVED':
    case 'ZA_PREGLED':
      return 'created';
    case 'SUBMITTING':
    case 'NOT_FISCALIZED':
      return 'sent';
    case 'FISCALIZED':
      return 'fiscalized';
    case 'REJECTED':
    case 'OTKAZAN':
      return 'failed';
    case 'OUTCOME_UNKNOWN':
    case 'RECONCILING':
      return 'unknown';
  }
}

const NAZIV_PLACANJA = new Map<VrstaPlacanja, string>(Object.entries(NACINI_PLACANJA).map(([k, v]) => [v, k]));

const iso = (d: Date): string => d.toISOString();
const pare = (n: number): string => uDecimalni(para(n));

export function prikaziRacun(z: ZapisRacuna, okruzenje: OkruzenjeMesta, javniIdovi: ReadonlyMap<string, string>): RacunApi {
  // Id zapisa jezgra zavisi od klijentovog ključa i ne izlazi iz servisa.
  const javni = (id: string): string => {
    const j = javniIdovi.get(id);
    if (!j) throw new Error('zapis nema javni identifikator');
    return j;
  };
  const rez = z.rezultat;
  const pr = z.pripremljen;
  const jeRefund = z.transakcija === 'Refund' && z.vrsta !== 'Copy';
  const ukupno = rez?.ukupno ?? z.ukupno;
  return {
    id: javni(z.id),
    object: 'receipt',
    type: jeRefund ? 'refund' : TIP[z.vrsta],
    fiscal_type: z.vrsta,
    transaction: z.transakcija === 'Sale' ? 'sale' : 'refund',
    status: statusIzStanja(z.stanje),
    state: spoljnoStanje(z.stanje),
    environment: okruzenje,
    sales_point_id: z.prodavnica,
    order_ref: z.porudzbina,
    cashier: z.kasir,
    total: ukupno !== undefined ? pare(ukupno) : null,
    items: (pr?.stavke ?? []).map((s) => ({
      name: s.naziv,
      quantity: uDecimalnuKolicinu(s.kolicina),
      unit_price: pare(s.cena),
      total: pare(s.ukupno),
      tax_labels: s.oznake,
    })),
    payments: (pr?.placanja ?? []).map((p) => ({ method: NAZIV_PLACANJA.get(p.vrsta) ?? 'other', amount: pare(p.iznos) })),
    invoice_number: rez?.pfrBroj ?? null,
    counter: rez?.brojac ?? null,
    issued_at: rez ? iso(rez.sdcDateTime) : null,
    verification_url: rez?.verificationUrl ?? null,
    journal: rez?.journal ?? null,
    tax_items: (rez?.porezi ?? []).map((p) => ({ label: p.oznaka, rate_percent: (p.stopa / 100).toFixed(2), tax_amount: pare(p.porez) })),
    original_receipt_id: z.originalId ? javni(z.originalId) : null,
    reference_invoice_number: z.referenca?.pfrBroj ?? null,
    reasons: z.razlozi.map((r) => ({ code: r.kod, detail: r.detalj })),
    created_at: iso(z.kreiran),
    updated_at: iso(z.azuriran),
  };
}
