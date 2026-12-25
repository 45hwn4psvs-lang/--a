import { z } from 'zod';
import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { greskaSema } from './schemas.js';

type JsonSema = Record<string, unknown>;

/** JSON Schema 2020-12 je ujedno i šema u OpenAPI 3.1, pa se zod šeme prenose bez pretvaranja. */
export function jsonSema(sema: z.ZodType, io: 'input' | 'output' = 'output'): JsonSema {
  const { $schema: _izbaci, ...ostalo } = z.toJSONSchema(sema, { target: 'draft-2020-12', io, unrepresentable: 'any' }) as JsonSema;
  return ostalo;
}

const OPISI: Record<number, string> = {
  400: 'Neispravan zahtev (npr. nedostaje Idempotency-Key, pokvaren JSON).',
  401: 'Nedostaje ili je neispravan API ključ.',
  403: 'Radnja nije dozvoljena za ovu vrstu ključa.',
  404: 'Nije pronađeno (račun, prodajno mesto ili original; uključuje i resurse drugog okruženja).',
  409:
    'Konflikt: Idempotency-Key je već upotrebljen za drugo telo, zahtev je još u obradi, radnja nije dozvoljena, ili: ' +
    'sale_already_recorded (trajno: ista porudžbina već ima drugi račun, ili je refundirana a nema reissue/deo), ' +
    'sale_pending_check (prolazno, uz Retry-After: raniji račun prodaje se još proverava kod PU), ' +
    'sale_blocked_needs_operator (ne ponavljati: raniji račun prodaje (details.receipt) ne može da se razreši proverom ' +
    'kod PFR-a; alarm potrebna_rucna_intervencija, postupak po runbook-u), ' +
    'duplicate_exists (prvo stornirati duplikat). details nosi račun koji smeta.',
  422:
    'Zahtev nije prošao proveru ili račun nije izdat (receipt_rejected, receipt_needs_review), ili manual_resolution_not_supported ' +
    '(accept i not_at_tax_authority više ne postoje).',
  500: 'Interna greška.',
};

export function ApiGreske(...statusi: number[]): MethodDecorator & ClassDecorator {
  const sema = jsonSema(greskaSema);
  return applyDecorators(...statusi.map((status) => ApiResponse({ status, description: OPISI[status] ?? 'Greška.', schema: sema })));
}
