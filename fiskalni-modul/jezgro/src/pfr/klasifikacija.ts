import { HttpGreska, type HttpOdgovor } from '../portovi/http.js';
import type { KlasaIshoda } from './pfr-connector.js';

/**
 * Ishod poziva → klasa. Pravilo idempotentnosti:
 * ODBIJEN se ne ponavlja; NIJE_POSLATO i PRIVREMENO (samo 429) smeju ponovo, ali tek posle GET-a;
 * ISHOD_NEPOZNAT (uključujući 409 i 503: proxy je možda već prosledio zahtev) ide samo na proveru kod PU.
 */
export function klasifikujOdgovor(o: HttpOdgovor): KlasaIshoda {
  if (o.status >= 200 && o.status < 300) return 'IZDAT';
  if (o.status === 400 || o.status === 422) return 'ODBIJEN';
  if (o.status === 401 || o.status === 403) return 'SERTIFIKAT';
  if (o.status === 429) return 'PRIVREMENO';
  return 'ISHOD_NEPOZNAT';
}

export function klasifikujGresku(e: unknown): KlasaIshoda {
  if (e instanceof HttpGreska) {
    // Posle slanja ni TLS greška ne dokazuje da račun nije potpisan.
    if (e.faza !== 'pre_slanja') return 'ISHOD_NEPOZNAT';
    return e.vrsta === 'tls' ? 'SERTIFIKAT' : 'NIJE_POSLATO';
  }
  return 'ISHOD_NEPOZNAT';
}
