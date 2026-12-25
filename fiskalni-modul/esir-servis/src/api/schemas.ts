import { z } from 'zod';

/** Novac je uvek tekst sa najviše dve decimale (nikad float), količina sa najviše tri. */
const iznos = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'iznos: decimalni broj sa najviše 2 decimale, npr. "120.00"');
const kolicina = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/, 'količina: decimalni broj sa najviše 3 decimale, npr. "1.5"');

export const TIPOVI_PRODAJE = ['normal', 'training', 'proforma'] as const;
export const NACINI_PLACANJA_API = ['cash', 'card', 'check', 'wire_transfer', 'voucher', 'mobile_money', 'other'] as const;
export const PDV_OZNAKE = ['S20', 'S10', 'Z', 'E', 'OE'] as const;

const orderRef = z.string().min(1).max(100);
const deo = z.string().min(1).max(100);
const kasir = z.string().min(1).max(100);
const kanal = z.enum(['web', 'pos', 'b2b', 'manual']).default('manual');
const lokacija = z.string().min(1).max(100);
const napomena = z.string().min(1).max(200);

const stavka = z.strictObject({
  name: z.string().min(1).max(256),
  quantity: kolicina,
  unit_price: iznos.describe('Jedinična cena sa PDV-om.'),
  tax_category: z.enum(PDV_OZNAKE).describe('PIM oznaka; prodajno mesto je prevodi u oznaku stope sa PFR-a.'),
  sku: z.string().min(1).max(100).optional(),
  gtin: z.string().regex(/^\d{8,14}$/).optional().describe('GTIN (8–14 cifara).'),
  exemption_reason: z.string().min(1).max(200).optional().describe('Obavezno za Z i E.'),
});

const placanje = z.strictObject({
  method: z.enum(NACINI_PLACANJA_API),
  amount: iznos.describe('Primljeno od kupca.'),
  change: iznos.optional().describe('Kusur (samo gotovina). Na račun ide amount − change.'),
});
const placanja = z.array(placanje).min(1).max(10).describe('Jedan ili više načina plaćanja (R-093, R-095).');
const povracaj = z.array(z.strictObject({ method: z.enum(NACINI_PLACANJA_API), amount: iznos })).min(1).max(10);

const kupac = z.strictObject({
  id: z.string().min(3).max(20).describe('Format `šifra:broj` po šifarniku PU, npr. `10:123456789`.'),
  cost_center_id: z.string().min(3).max(50).optional().describe('Opciono polje kupca `šifra:broj`; samo na Promet Prodaji (type normal i zatvaranje avansa).'),
});

const referenca = z.strictObject({
  original_invoice_number: z.string().min(1).max(100).describe('PFR broj originalnog računa (invoice_number).'),
});

const prodaja = z.strictObject({
  type: z.enum(TIPOVI_PRODAJE),
  sales_point_id: z.uuid(),
  order_ref: orderRef.optional().describe('Vaša oznaka porudžbine. Obavezna za live_ ključ; test_ ključ bez nje uzima Idempotency-Key.'),
  deo: deo
    .optional()
    .describe('Deo porudžbine. Obavezan za svaki sledeći račun iste vrste za isti order_ref (paket, rata). Bez njega se isti sadržaj vraća kao postojeći račun, a drugi sadržaj daje 409 sale_already_recorded.'),
  channel: kanal,
  location: lokacija.optional(),
  cashier: kasir,
  items: z.array(stavka).min(1).max(200),
  discount: iznos.optional().describe('Popust na nivou računa.'),
  payments: placanja,
  buyer: kupac.optional(),
  expected_total: iznos.optional().describe('Iznos koji očekujete; ako se ne poklopi do pare, zahtev se odbija.'),
  note: napomena.optional(),
  reissue: z
    .boolean()
    .optional()
    .describe('Izričit nov račun za porudžbinu čiji je isti račun potpuno refundiran (npr. posle storna). Bez njega (i bez deo): 409 sale_already_recorded.'),
});

const kopija = z.strictObject({
  type: z.literal('copy'),
  reference: referenca,
  cashier: kasir.optional(),
});

const stavkeRefundacije = z
  .array(z.strictObject({ index: z.number().int().min(0).max(1000), quantity: kolicina }))
  .min(1)
  .max(200)
  .optional()
  .describe('Bez stavki: sav ostatak računa. `index` je redni broj stavke na originalu.');

const refundacija = z.strictObject({
  type: z.enum(['refund', 'training_refund']),
  reference: referenca,
  buyer: kupac.describe('Obavezan za refundaciju.'),
  items: stavkeRefundacije,
  payments: povracaj.optional(),
  cashier: kasir.optional(),
});

const refundacijaPredracuna = z.strictObject({
  type: z.literal('proforma_refund'),
  reference: referenca,
  buyer: kupac.describe('Obavezan za refundaciju.'),
  cashier: kasir.optional(),
});

export const zahtevZaRacunSema = z.discriminatedUnion('type', [prodaja, kopija, refundacija, refundacijaPredracuna]);
export type ZahtevZaRacunApi = z.infer<typeof zahtevZaRacunSema>;
export type ProdajaApi = z.infer<typeof prodaja>;
export type KopijaApi = z.infer<typeof kopija>;
export type RefundacijaApi = z.infer<typeof refundacija>;
export type RefundacijaPredracunaApi = z.infer<typeof refundacijaPredracuna>;

/** Kopija po id-ju nema polja (jezgro kopira original kakav je). */
export const kopijaPoIdSema = z.strictObject({}).optional();

export const stornoSema = z.strictObject({
  reason: z.string().trim().min(1).max(200).describe('Razlog storna (obavezan).'),
  cashier: kasir.optional(),
});
export type StornoApi = z.infer<typeof stornoSema>;

const operater = z.string().trim().min(1).max(100).describe('Ko donosi odluku.');
const razlogOdluke = z.string().trim().min(1).max(200);
export const prihvatiSema = z.strictObject({
  operator: operater,
  reason: razlogOdluke,
  invoice_number: z.string().min(1).max(100).describe('PFR broj računa nađenog kod PU (iz `reasons`, ili sa portala PU).'),
  issued_at: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('PFR vreme računa sa portala PU; navodi se kad je ishod slanja nepoznat, a provera kroz PFR ne vraća račun.'),
});
export const odbaciSema = z.strictObject({
  operator: operater,
  reason: razlogOdluke,
  not_at_tax_authority: z
    .strictObject({
      confirmed: z.literal(true),
      evidence: z.string().trim().min(10).max(1000).describe('Kako je provereno (npr. pretraga portala PU: period, iznos, ko i kada).'),
    })
    .optional()
    .describe('Izričita potvrda „ne postoji kod PU“; obavezna kad je ishod slanja nepoznat, a provera kroz PFR nije moguća.'),
});
export type PrihvatiApi = z.infer<typeof prihvatiSema>;
export type OdbaciApi = z.infer<typeof odbaciSema>;

// ───────── avansi ─────────

const specifikacija = z
  .array(z.strictObject({ tax_category: z.enum(PDV_OZNAKE), amount: iznos }))
  .min(1)
  .max(PDV_OZNAKE.length)
  .describe('Iznos po poreskoj oznaci (svaka najviše jednom).');

const uplata = z.strictObject({
  cashier: kasir,
  channel: kanal,
  location: lokacija.optional(),
  specification: specifikacija,
  payments: placanja.describe('Zbir (umanjen za kusur) mora biti jednak zbiru specification.'),
  buyer: kupac.optional(),
  paid_at: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('ESIR vreme (R-057): kada je uplata primljena. Obavezno ga pošaljite kad datum uplate nije današnji.'),
  note: napomena.optional().describe('Podrazumevano order_ref.'),
  deo: deo.optional().describe('Obavezan za ratu istog iznosa i sadržaja kao neka ranija; inače se vraća ranija (200).'),
  order_total: iznos.optional().describe('Ukupna vrednost porudžbine (štiti od preplate avansa).'),
});

export const otvaranjeAvansaSema = uplata.extend({ sales_point_id: z.uuid(), order_ref: orderRef });
export const uplataAvansaSema = uplata;
export type OtvaranjeAvansaApi = z.infer<typeof otvaranjeAvansaSema>;
export type UplataAvansaApi = z.infer<typeof uplataAvansaSema>;

export const zatvaranjeAvansaSema = z.strictObject({
  cashier: kasir,
  channel: kanal,
  location: lokacija.optional(),
  items: z.array(stavka).min(1).max(200),
  discount: iznos.optional(),
  payments: z
    .array(placanje)
    .max(10)
    .describe('Samo ostatak posle avansa: plaćanja + iznos refundiranog avansa = ukupno (inače 422 payment_mismatch). Kad avans pokriva sve: prazan niz.'),
  buyer: kupac.optional(),
  expected_total: iznos.optional(),
  note: napomena.optional(),
  deo: deo.optional(),
  last: z.boolean().default(true).describe('Poslednji paket: zatvara ceo preostali avans.'),
});
export type ZatvaranjeAvansaApi = z.infer<typeof zatvaranjeAvansaSema>;

export const povracajAvansaSema = z.strictObject({
  buyer: kupac.describe('Obavezan za refundaciju.'),
  specification: specifikacija.optional().describe('Bez njega: ceo preostali avans.'),
  payments: povracaj.optional(),
  cashier: kasir.optional(),
});
export type PovracajAvansaApi = z.infer<typeof povracajAvansaSema>;

// ───────── odgovori ─────────

const razlog = z.object({ code: z.string(), detail: z.string() });

export const racunSema = z.object({
  id: z.string().describe('Identifikator računa (UUID koji dodeljuje server).'),
  object: z.literal('receipt'),
  type: z.enum(['normal', 'training', 'proforma', 'advance', 'copy', 'refund']),
  fiscal_type: z.enum(['Normal', 'Training', 'Proforma', 'Advance', 'Copy']).describe('invoiceType kako je otišao PFR-u (isti na sandbox-u i u produkciji).'),
  transaction: z.enum(['sale', 'refund']),
  status: z.enum(['issued', 'processing', 'outcome_unknown', 'rejected', 'needs_review', 'otkazan']),
  state: z.enum(['created', 'sent', 'fiscalized', 'failed', 'unknown']).describe('Spoljno stanje (ADR 0001 (d)).'),
  environment: z.enum(['sandbox', 'production']),
  sales_point_id: z.string(),
  order_ref: z.string(),
  cashier: z.string(),
  total: z.string().nullable(),
  items: z.array(
    z.object({ name: z.string(), sku: z.string().nullable(), gtin: z.string().nullable(), quantity: z.string(), unit_price: z.string(), total: z.string(), tax_labels: z.array(z.string()) }),
  ),
  payments: z.array(z.object({ method: z.string(), amount: z.string() })),
  change: z.string().nullable().describe('Ukupan kusur.'),
  advance: z
    .object({ paid: z.string(), vat: z.string(), remaining: z.string() })
    .nullable()
    .describe('Konačni račun posle avansa: „Плаћено авансом“, „ПДВ на аванс“, „Преостало за плаћање“ (štampa ih ESIR).'),
  buyer: z.object({ id: z.string(), cost_center_id: z.string().nullable() }).nullable(),
  esir_number: z.string().nullable().describe('ESIR broj pod kojim je poslat PFR-u.'),
  flags: z.array(z.enum(['esir_number_missing'])),
  storno_reason: z.string().nullable(),
  operator_decision: z
    .object({
      type: z.enum(['accepted', 'rejected']),
      operator: z.string(),
      reason: z.string(),
      decided_at: z.string(),
      evidence: z.string().nullable().describe('Dokaz uz potvrdu „ne postoji kod PU“.'),
    })
    .nullable(),
  invoice_number: z.string().nullable(),
  counter: z.string().nullable(),
  issued_at: z.string().nullable(),
  verification_url: z.string().nullable(),
  journal: z.string().nullable(),
  tax_items: z.array(z.object({ label: z.string(), rate_percent: z.string(), tax_amount: z.string() })),
  original_receipt_id: z.string().nullable(),
  reference_invoice_number: z.string().nullable(),
  reasons: z.array(razlog),
  created_at: z.string(),
  updated_at: z.string(),
});
export type RacunApi = z.infer<typeof racunSema>;

export const racunSaKopijomSema = racunSema.extend({
  copy: racunSema.nullable().describe('Kopija refundacije (kod gotovine se izdaje uz refundaciju).'),
});
export type RacunSaKopijomApi = z.infer<typeof racunSaKopijomSema>;

export const lanacSema = z.object({
  id: z.string().describe('chainId za /v1/advances/{chainId}/…'),
  order_ref: z.string(),
  sales_point_id: z.string().nullable(),
  state: z.enum(['pending', 'open', 'partially_closed', 'closed']).describe('pending: prvi avans još nije izdat.'),
  final_sale_pending: z.boolean().describe('Avans je refundiran, a konačni račun nije izdat: ponovite zatvaranje.'),
  order_total: z.string().nullable(),
  paid_total: z.string(),
  remaining_total: z.string(),
  taxes: z.array(z.object({ tax_label: z.string(), paid: z.string(), used: z.string(), refunded: z.string(), remaining: z.string() })),
  documents: z.array(
    z.object({
      type: z.enum(['advance_sale', 'closing_refund', 'advance_refund', 'final_sale', 'imported']),
      invoice_number: z.string(),
      total: z.string(),
      issued_at: z.string(),
    }),
  ),
  unresolved_duplicates: z
    .array(z.object({ receipt_id: z.string(), invoice_number: z.string().nullable() }))
    .describe('Duplirani dokumenti lanca kod PU: stornirajte ih (POST /v1/receipts/{id}/storno) pre zatvaranja ili povraćaja.'),
});
export type LanacApi = z.infer<typeof lanacSema>;

export const avansSema = racunSaKopijomSema.extend({ chain: lanacSema });
export type AvansApi = z.infer<typeof avansSema>;

export const zatvaranjeSema = z.object({
  object: z.literal('advance_close'),
  chain: lanacSema,
  advance_refund: racunSema.nullable(),
  final_receipt: racunSema.nullable(),
});
export type ZatvaranjeApi = z.infer<typeof zatvaranjeSema>;

export const statusSema = z.object({
  service: z.object({ name: z.string(), version: z.string(), esir_number: z.string().nullable() }),
  environment: z.enum(['sandbox', 'production']),
  sales_points: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      environment: z.enum(['sandbox', 'production']),
      pfr: z.object({
        ok: z.boolean(),
        time: z.string().nullable(),
        error: z.string().nullable(),
        tax_rates: z.array(
          z.object({ label: z.string(), rate_percent: z.string(), name: z.string(), category: z.string(), valid_from: z.string() }),
        ),
      }),
    }),
  ),
});

export const greskaSema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    request_id: z.string().optional(),
    details: z.unknown().optional(),
  }),
});

export const zdravljeSema = z.object({ status: z.enum(['ok', 'degraded']), version: z.string(), db: z.enum(['up', 'down']), time: z.string() });
