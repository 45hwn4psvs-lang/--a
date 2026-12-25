import {
  para,
  parseDinari,
  parseKolicina,
  uDecimalni,
  uDecimalnuKolicinu,
  type VrstaPlacanja,
  type Placanje,
  type PresekLanca,
  type AvansniLanac,
  type StanjeObrade,
  type StavkaRefundacije,
  type ZahtevZaRacun,
  type ZapisRacuna,
} from '@e-most/fiskalno-jezgro';
import { NACINI_PLACANJA } from '../fiskal/fiscal-factory.js';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';
import { ApiProblem } from './errors.js';
import { kupacJezgra } from './kupac.js';
import type { LanacApi, ProdajaApi, RacunApi, RefundacijaApi } from './schemas.js';

export const KANALI = { web: 'sajt', pos: 'pos', b2b: 'b2b', manual: 'rucno' } as const;

/** Polja prodaje zajednička za POST /v1/receipts i konačni račun avansa. */
export type TeloProdaje = Pick<
  ProdajaApi,
  'channel' | 'location' | 'cashier' | 'items' | 'discount' | 'payments' | 'buyer' | 'expected_total' | 'note' | 'deo'
>;

/** Količina × cena sa PDV-om, half-up na paru (isto kao jezgro; ovde samo za proveru zbira). */
function ukupnoStavke(kolicinaHiljaditih: number, cena: number): bigint {
  return (BigInt(kolicinaHiljaditih) * BigInt(cena) + 500n) / 1000n;
}

function dinari(tekst: string): number {
  return parseDinari(tekst);
}

/** Očekivani iznos računa iz stavki i popusta (pare). */
export function ocekivaniIznos(b: TeloProdaje): bigint {
  let zbir = 0n;
  for (const s of b.items) zbir += ukupnoStavke(parseKolicina(s.quantity), dinari(s.unit_price));
  const popust = b.discount ? BigInt(dinari(b.discount)) : 0n;
  if (popust > zbir) throw new ApiProblem(422, 'invalid_discount', 'Popust je veći od zbira stavki.');
  return zbir - popust;
}

export function placanjaPrimljena(placanja: ProdajaApi['payments']): bigint {
  let zbir = 0n;
  for (const p of placanja) {
    const primljeno = BigInt(dinari(p.amount));
    const kusur = BigInt(p.change ? dinari(p.change) : 0);
    if (kusur > 0n && p.method !== 'cash') throw new ApiProblem(422, 'invalid_change', 'Kusur postoji samo kod gotovine.');
    if (kusur > primljeno) throw new ApiProblem(422, 'invalid_change', 'Kusur ne može biti veći od primljenog iznosa.');
    zbir += primljeno - kusur;
  }
  return zbir;
}

/** Zahtev jezgra iz API tela. `vremeOdluke` je trenutak prvog prijema (čuva se uz Idempotency-Key). */
export function zahtevJezgra(
  b: TeloProdaje,
  kljuc: string,
  mestoId: string,
  vremeOdluke: Date,
  porudzbina: string,
  dozvoljenoPolje: boolean,
  /** Konačni posle avansa: plaćanja pokrivaju samo ostatak (tačan zbir proverava jezgro, koje zna avans). */
  ostatak = false,
): ZahtevZaRacun {
  const ocekivano = ocekivaniIznos(b);
  const primljeno = placanjaPrimljena(b.payments);
  if (b.expected_total !== undefined && BigInt(dinari(b.expected_total)) !== ocekivano) {
    throw new ApiProblem(422, 'total_mismatch', `Zbir stavki je ${uDecimalni(para(Number(ocekivano)))}, a očekivano je ${b.expected_total}.`);
  }
  if (ostatak ? primljeno > ocekivano : primljeno !== ocekivano) {
    throw new ApiProblem(422, 'payment_mismatch', 'Zbir plaćanja (umanjen za kusur) mora biti jednak ukupnom iznosu računa.');
  }
  const z: ZahtevZaRacun = {
    kljucIdempotentnosti: kljuc,
    prodavnica: mestoId,
    kanal: KANALI[b.channel],
    porudzbina,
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
    placanja: placanjaZahteva(b.payments),
    ocekivaniIznos: para(Number(ocekivano)),
  };
  if (b.location) z.lokacija = b.location;
  if (b.discount && dinari(b.discount) > 0) z.popust = parseDinari(b.discount);
  if (b.buyer) z.kupac = kupacJezgra(b.buyer, { dozvoljenoPolje, placanja: b.payments });
  if (b.note) z.napomena = b.note;
  if (b.deo) z.deo = b.deo;
  return z;
}

export function placanjaZahteva(placanja: ProdajaApi['payments']): ZahtevZaRacun['placanja'] {
  return placanja.map((p) => ({ naziv: p.method, iznos: parseDinari(p.amount), ...(p.change ? { kusur: parseDinari(p.change) } : {}) }));
}

export function stavkeRefundacijeIzTela(b: RefundacijaApi): StavkaRefundacije[] | undefined {
  return b.items?.map((s) => ({ stavka: s.index, kolicina: parseKolicina(s.quantity) }));
}

export function placanjaRefundacijeIzTela(b: Pick<RefundacijaApi, 'payments'>): Placanje[] | undefined {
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
  const esirBroj = z.esirBroj ?? null;
  const avans = z.avans;
  const preostalo = avans && ukupno !== undefined ? ukupno - avans.placeno - (pr?.placanja ?? []).reduce((s, p) => s + p.iznos, 0) : 0;
  const kupac = pr?.kupac ?? z.zahtev?.kupac;
  const kusur = (z.zahtev?.placanja ?? []).reduce((s, p) => s + (p.kusur ?? 0), 0);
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
      sku: s.sifra ?? null,
      gtin: s.gtin ?? null,
      quantity: uDecimalnuKolicinu(s.kolicina),
      unit_price: pare(s.cena),
      total: pare(s.ukupno),
      tax_labels: s.oznake,
    })),
    payments: (pr?.placanja ?? []).map((p) => ({ method: NAZIV_PLACANJA.get(p.vrsta) ?? 'other', amount: pare(p.iznos) })),
    change: kusur > 0 ? pare(kusur) : null,
    // PU: ova tri podatka štampa ESIR na konačnom računu; ne šalju se PFR-u.
    advance: avans ? { paid: pare(avans.placeno), vat: pare(avans.pdv), remaining: pare(preostalo) } : null,
    // Kopija ne nosi opciono polje kupca (R-047).
    buyer: kupac ? { id: kupac.buyerId, cost_center_id: z.vrsta === 'Copy' ? null : (kupac.buyerCostCenterId ?? null) } : null,
    esir_number: esirBroj,
    flags: !esirBroj && z.pokusaji > 0 ? ['esir_number_missing'] : [],
    storno_reason: z.razlogStorna ?? null,
    operator_decision: z.odluka
      ? {
          type: z.odluka.vrsta === 'prihvaceno' ? 'accepted' : 'rejected',
          operator: z.odluka.operater,
          reason: z.odluka.razlog,
          decided_at: iso(z.odluka.vreme),
          evidence: z.odluka.dokazNePostoji ?? null,
        }
      : null,
    invoice_number: rez?.pfrBroj ?? null,
    counter: rez?.brojac || null,
    issued_at: rez ? iso(rez.sdcDateTime) : null,
    // Prazno kad je broj sa portala PU uneo operater.
    verification_url: rez?.verificationUrl || null,
    journal: rez?.journal || null,
    tax_items: (rez?.porezi ?? []).map((p) => ({ label: p.oznaka, rate_percent: (p.stopa / 100).toFixed(2), tax_amount: pare(p.porez) })),
    original_receipt_id: z.originalId ? javni(z.originalId) : null,
    reference_invoice_number: z.referenca?.pfrBroj ?? null,
    reasons: z.razlozi.map((r) => ({ code: r.kod, detail: r.detalj })),
    created_at: iso(z.kreiran),
    updated_at: iso(z.azuriran),
  };
}

// ───────── avansni lanac ─────────

/** chainId je porudžbina (base64url): poznat je i pre nego što prvi avans bude izdat. Okruženje dolazi iz ključa. */
export const idLancaApi = (porudzbina: string): string => `adv_${Buffer.from(porudzbina, 'utf8').toString('base64url')}`;

export function porudzbinaIzIda(chainId: string): string | undefined {
  const m = /^adv_([A-Za-z0-9_-]{1,600})$/.exec(chainId);
  const porudzbina = m?.[1] ? Buffer.from(m[1], 'base64url').toString('utf8') : '';
  return porudzbina && idLancaApi(porudzbina) === chainId ? porudzbina : undefined;
}

const TIP_DOKUMENTA = {
  uplata: 'advance_sale',
  zatvaranje: 'closing_refund',
  povracaj: 'advance_refund',
  konacni: 'final_sale',
  uvoz: 'imported',
} as const;

export function prikaziLanac(
  porudzbina: string,
  avans: { lanac: AvansniLanac; presek: PresekLanca; duplikati: ZapisRacuna[] } | undefined,
  javniIdovi: ReadonlyMap<string, string>,
): LanacApi {
  const l = avans?.lanac;
  const p = avans?.presek;
  const stanja = { otvoren: 'open', delimicno_zatvoren: 'partially_closed', zatvoren: 'closed' } as const;
  return {
    id: idLancaApi(porudzbina),
    order_ref: porudzbina,
    sales_point_id: l?.fiskalnoMestoId ?? null,
    state: p ? stanja[p.stanje] : 'pending',
    final_sale_pending: l?.zatvaranjeUToku !== undefined,
    order_total: l?.ukupnoPorudzbine !== undefined ? pare(l.ukupnoPorudzbine) : null,
    paid_total: pare(p?.ukupnoUplaceno ?? 0),
    remaining_total: pare(p?.ukupnoPreostalo ?? 0),
    taxes: Object.keys(p?.uplaceno ?? {}).map((oznaka) => ({
      tax_label: oznaka,
      paid: pare(p?.uplaceno[oznaka] ?? 0),
      used: pare(p?.zatvoreno[oznaka] ?? 0),
      refunded: pare(p?.vraceno[oznaka] ?? 0),
      remaining: pare(p?.preostalo[oznaka] ?? 0),
    })),
    documents: (l?.dokumenti ?? []).map((d) => ({
      type: TIP_DOKUMENTA[d.vrsta],
      invoice_number: d.pfrBroj,
      total: pare(Object.values(d.poOznaci).reduce((a, b) => a + b, 0)),
      issued_at: iso(d.vreme),
    })),
    unresolved_duplicates: (avans?.duplikati ?? []).map((d) => ({ receipt_id: javniIdovi.get(d.id) ?? '', invoice_number: d.rezultat?.pfrBroj ?? null })),
  };
}
