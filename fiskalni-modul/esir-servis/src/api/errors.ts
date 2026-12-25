import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { jeFiskalnaGreska, type KodGreske } from '@e-most/fiskalno-jezgro';
import type { Request, Response } from 'express';
import { ZodError } from 'zod';
import { BazaZauzeta } from '../db/db.js';
import { ocistiTekst } from '../ports/redakcija.js';

/** Greška koju servis svesno vraća klijentu: stabilan `code`, bezbedna poruka, opciono `details`. */
export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly zaglavlja: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiProblem';
  }
}

const KODOVI_JEZGRA: Partial<Record<KodGreske, { status: number; code: string }>> = {
  KLJUC_DRUGO_TELO: { status: 409, code: 'idempotency_key_reused' },
  U_OBRADI: { status: 409, code: 'request_in_progress' },
  PRODAJA_ZAUZETA: { status: 409, code: 'sale_already_recorded' },
  PRODAJA_NA_PROVERI: { status: 409, code: 'sale_pending_check' },
  PRODAJA_BLOKIRANA: { status: 409, code: 'sale_blocked_needs_operator' },
  BRAVA_IZGUBLJENA: { status: 409, code: 'concurrent_update' },
  POSTOJI_DUPLIKAT: { status: 409, code: 'duplicate_exists' },
  NEPOZNAT_RACUN: { status: 404, code: 'original_not_found' },
  NEPOZNATO_MESTO: { status: 404, code: 'sales_point_not_found' },
  NEDOZVOLJENA_RADNJA: { status: 409, code: 'action_not_allowed' },
  KOLICINA_PREKO_ORIGINALA: { status: 409, code: 'refund_exceeds_original' },
  IZDAO_MINIMAX: { status: 422, code: 'issued_elsewhere' },
  REFUNDACIJA_BEZ_KUPCA: { status: 422, code: 'buyer_required' },
  NEISPRAVAN_KUPAC: { status: 422, code: 'invalid_buyer' },
  NEISPRAVNA_KOLICINA: { status: 422, code: 'invalid_quantity' },
  NEISPRAVAN_IZNOS: { status: 422, code: 'invalid_amount' },
  PREKORACENJE: { status: 422, code: 'invalid_amount' },
  BEZ_REFERENCE: { status: 422, code: 'reference_required' },
  KONFLIKT_VERZIJE: { status: 409, code: 'concurrent_update' },
  NEPROMENLJIV_ZAPIS: { status: 409, code: 'receipt_immutable' },
  NEPOZNAT_LANAC: { status: 404, code: 'chain_not_found' },
  AVANS_ZATVOREN: { status: 409, code: 'advance_closed' },
  AVANS_CEO_UPLACEN: { status: 409, code: 'advance_exceeds_order' },
  SPECIFIKACIJA_NE_ODGOVARA: { status: 422, code: 'specification_mismatch' },
  PLACANJE_NEJASNO: { status: 422, code: 'payment_mismatch' },
  ZBIR_NULA: { status: 422, code: 'zero_amount' },
  STORNO_BEZ_RAZLOGA: { status: 422, code: 'reason_required' },
};

export interface TeloGreske {
  error: { code: string; message: string; request_id?: string; details?: unknown };
}

/**
 * Jedan oblik greške za ceo API. Neočekivane greške vraćaju samo `internal_error` i identifikator zahteva;
 * poruka izvorne greške ide u log, a ne klijentu (može sadržati detalje baze ili tajni).
 */
@Catch()
export class SveGreskeFilter implements ExceptionFilter {
  catch(e: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { id?: string }>();
    const res = http.getResponse<Response>();
    const requestId = req.id;
    const salji = (status: number, code: string, message: string, details?: unknown, zaglavlja: Record<string, string> = {}): void => {
      const telo: TeloGreske = { error: { code, message, ...(requestId ? { request_id: requestId } : {}), ...(details !== undefined ? { details } : {}) } };
      for (const [k, v] of Object.entries(zaglavlja)) res.setHeader(k, v);
      res.status(status).json(telo);
    };

    if (e instanceof ApiProblem) return salji(e.status, e.code, e.message, e.details, e.zaglavlja);
    if (e instanceof BazaZauzeta) return salji(503, 'service_busy', 'Servis je trenutno preopterećen; ponovite uskoro.', undefined, { 'Retry-After': '1' });
    if (e instanceof ZodError) {
      return salji(422, 'validation_failed', 'Zahtev nije ispravan.', e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    }
    if (jeFiskalnaGreska(e)) {
      const m = KODOVI_JEZGRA[e.kod];
      if (m) return salji(m.status, m.code, e.message.replace(/^[A-Z_]+: /, ''), undefined);
      return salji(422, 'rejected', e.message.replace(/^[A-Z_]+: /, ''));
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      // Nest pakuje grešku body-parsera u BadRequestException; izvorna greška je u `cause`.
      const uzrok = (e.cause ?? null) as { type?: string } | null;
      if (status === 400 && uzrok?.type === 'entity.parse.failed') return salji(400, 'invalid_json', 'Telo zahteva nije ispravan JSON.');
      const kod = status === 404 ? 'not_found' : status === 405 ? 'method_not_allowed' : status === 413 ? 'payload_too_large' : status === 400 ? 'bad_request' : 'http_error';
      return salji(status, kod, status === 404 ? 'Putanja ne postoji.' : e.message);
    }
    // Greške body-parsera (express) nose status i type.
    const x = e as { status?: number; type?: string } | null;
    if (x && typeof x.status === 'number' && x.status >= 400 && x.status < 500) {
      return salji(x.status, x.type === 'entity.parse.failed' ? 'invalid_json' : 'bad_request', x.type === 'entity.parse.failed' ? 'Telo zahteva nije ispravan JSON.' : 'Neispravan zahtev.');
    }
    process.stderr.write(JSON.stringify({ t: new Date().toISOString(), nivo: 'error', poruka: 'neobrađena greška', request_id: requestId, tip: e instanceof Error ? e.name : typeof e, detalj: e instanceof Error ? ocistiTekst(e.message).slice(0, 300) : undefined }) + '\n');
    return salji(500, 'internal_error', 'Interna greška. Navedite request_id pri prijavi.');
  }
}
