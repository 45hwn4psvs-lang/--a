import { HttpGreska, type HttpOdgovor } from '../portovi/http.js';
import type { KlasaIshoda } from './pfr-connector.js';

/**
 * Ishod poziva → klasa. Pravilo idempotentnosti:
 * ODBIJEN se ne ponavlja; NIJE_POSLATO i PRIVREMENO smeju ponovo (isti RequestId);
 * ISHOD_NEPOZNAT se nikad ne šalje ponovo bez provere kod PU.
 */
export function klasifikujOdgovor(o: HttpOdgovor): KlasaIshoda {
  if (o.status >= 200 && o.status < 300) return 'IZDAT';
  if (o.status === 400 || o.status === 422) return 'ODBIJEN';
  if (o.status === 401 || o.status === 403) return 'SERTIFIKAT';
  if (o.status === 409 || o.status === 429 || o.status === 503) return 'PRIVREMENO';
  return 'ISHOD_NEPOZNAT';
}

export function klasifikujGresku(e: unknown): KlasaIshoda {
  if (e instanceof HttpGreska) {
    if (e.vrsta === 'tls') return 'SERTIFIKAT';
    return e.faza === 'pre_slanja' ? 'NIJE_POSLATO' : 'ISHOD_NEPOZNAT';
  }
  return 'ISHOD_NEPOZNAT';
}
