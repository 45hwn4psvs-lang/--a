import { LINIJA_POTPIS, NATPIS_POTPIS, type Racun } from './racun.js';

/**
 * TXT (UTF-8, bez BOM). Redovi žurnala ostaju bajt za bajt; dodaje se URL za proveru pre završne linije
 * (tekst nema QR, pa URL ide uvek), a potpis i reklama posle žurnala.
 */
export function tekst(r: Racun): string {
  const eol = r.journal.includes('\r\n') ? '\r\n' : '\n';
  const zatvoren = (s: string): string => (s === '' || s.endsWith('\n') ? s : s + eol);
  const dodaci = [
    ...(r.potpisKupca ? ['', NATPIS_POTPIS, '', LINIJA_POTPIS] : []),
    ...(r.reklama ? ['', ...r.reklama.split('\n')] : []),
  ];
  const telo = zatvoren(r.pre.join('')) + r.url + eol + r.posle.join('');
  return zatvoren(telo) + dodaci.map((d) => d + eol).join('');
}
