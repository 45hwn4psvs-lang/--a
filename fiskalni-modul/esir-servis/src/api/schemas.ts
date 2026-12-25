import { z } from 'zod';

/** Novac je uvek tekst sa najviše dve decimale (nikad float), količina sa najviše tri. */
const iznos = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'iznos: decimalni broj sa najviše 2 decimale, npr. "120.00"');
const kolicina = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/, 'količina: decimalni broj sa najviše 3 decimale, npr. "1.5"');

export const TIPOVI_PRODAJE = ['normal', 'training', 'proforma', 'advance'] as const;
export const NACINI_PLACANJA_API = ['cash', 'card', 'check', 'wire_transfer', 'voucher', 'mobile_money', 'other'] as const;
export const PDV_OZNAKE = ['S20', 'S10', 'Z', 'E', 'OE'] as const;

const stavka = z.strictObject({
  name: z.string().min(1).max(256),
  quantity: kolicina,
  unit_price: iznos.describe('Jedinična cena sa PDV-om.'),
  tax_category: z.enum(PDV_OZNAKE).describe('PIM oznaka; prodajno mesto je prevodi u oznaku stope sa PFR-a.'),
  sku: z.string().min(1).max(100).optional(),
  gtin: z.string().regex(/^\d{8,14}$/).optional(),
  exemption_reason: z.string().min(1).max(200).optional().describe('Obavezno za Z i E.'),
});

const placanje = z.strictObject({
  method: z.enum(NACINI_PLACANJA_API),
  amount: iznos.describe('Primljeno od kupca.'),
  change: iznos.optional().describe('Vraćeno kupcu (samo gotovina).'),
});

const kupac = z.strictObject({
  id: z.string().min(3).max(40).describe('Format `šifra:broj`, npr. `10:123456789`.'),
  cost_center_id: z.string().min(1).max(40).optional(),
});

const referenca = z.strictObject({
  original_invoice_number: z.string().min(1).max(100).describe('ESIR broj originalnog računa (invoice_number).'),
});

const prodaja = z.strictObject({
  type: z.enum(TIPOVI_PRODAJE),
  sales_point_id: z.uuid(),
  order_ref: z.string().min(1).max(100).optional().describe('Vaša oznaka porudžbine. Obavezna za live_ ključ; test_ ključ bez nje uzima Idempotency-Key.'),
  deo: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('Deo porudžbine. Obavezan za svaki sledeći račun iste vrste za isti order_ref (paket, rata). Bez njega se isti sadržaj vraća kao postojeći račun, a drugi sadržaj daje 409 sale_already_recorded.'),
  channel: z.enum(['web', 'pos', 'b2b', 'manual']).default('manual'),
  location: z.string().min(1).max(100).optional(),
  cashier: z.string().min(1).max(100),
  items: z.array(stavka).min(1).max(200),
  discount: iznos.optional().describe('Popust na nivou računa.'),
  payments: z.array(placanje).min(1).max(10),
  buyer: kupac.optional(),
  expected_total: iznos.optional().describe('Iznos koji očekujete; ako se ne poklopi do pare, zahtev se odbija.'),
  note: z.string().min(1).max(200).optional(),
});

const kopija = z.strictObject({
  type: z.literal('copy'),
  reference: referenca,
  cashier: z.string().min(1).max(100).optional(),
});

const refundacija = z.strictObject({
  type: z.literal('refund'),
  reference: referenca,
  buyer: kupac.describe('Obavezan za refundaciju.'),
  items: z
    .array(z.strictObject({ index: z.number().int().min(0).max(1000), quantity: kolicina }))
    .min(1)
    .max(200)
    .optional()
    .describe('Bez stavki: sav ostatak računa. `index` je redni broj stavke na originalu.'),
  payments: z.array(z.strictObject({ method: z.enum(NACINI_PLACANJA_API), amount: iznos })).min(1).max(10).optional(),
  cashier: z.string().min(1).max(100).optional(),
});

export const zahtevZaRacunSema = z.discriminatedUnion('type', [prodaja, kopija, refundacija]);
export type ZahtevZaRacunApi = z.infer<typeof zahtevZaRacunSema>;
export type ProdajaApi = z.infer<typeof prodaja>;
export type KopijaApi = z.infer<typeof kopija>;
export type RefundacijaApi = z.infer<typeof refundacija>;

// ───────── odgovori ─────────

const razlog = z.object({ code: z.string(), detail: z.string() });

export const racunSema = z.object({
  id: z.string().describe('Identifikator računa (UUID koji dodeljuje server).'),
  object: z.literal('receipt'),
  type: z.enum(['normal', 'training', 'proforma', 'advance', 'copy', 'refund']),
  fiscal_type: z.enum(['Normal', 'Training', 'Proforma', 'Advance', 'Copy']).describe('invoiceType kako je otišao PFR-u. Na sandbox-u je promet Training.'),
  transaction: z.enum(['sale', 'refund']),
  status: z.enum(['issued', 'processing', 'outcome_unknown', 'rejected', 'needs_review', 'otkazan']),
  state: z.enum(['created', 'sent', 'fiscalized', 'failed', 'unknown']).describe('Spoljno stanje (ADR 0001 (d)).'),
  environment: z.enum(['sandbox', 'production']),
  sales_point_id: z.string(),
  order_ref: z.string(),
  cashier: z.string(),
  total: z.string().nullable(),
  items: z.array(z.object({ name: z.string(), quantity: z.string(), unit_price: z.string(), total: z.string(), tax_labels: z.array(z.string()) })),
  payments: z.array(z.object({ method: z.string(), amount: z.string() })),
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
