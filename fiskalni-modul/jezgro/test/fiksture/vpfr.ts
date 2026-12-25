// Lažni V-PFR po sandbox-u 2026-12-25: nema dedupe-a po RequestId (E-06), nepoznat RequestId → 200 `null`
// (E-05), GET vraća poslednji potpisan račun za RequestId (R-135). POST može biti potpisan sa kašnjenjem.
import { HttpGreska } from '../../src/portovi/http.js';
import { json } from '../../src/testing.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './pfr.js';
import type { okruzenje } from './servis.js';

export interface Ponasanje {
  potpisPosleMs?: number;
  odgovor?: 'ok' | 'timeout' | '503' | 'tls_posle' | 'pre_slanja';
}

const SLOVO: Record<string, string> = { Normal: 'П', Training: 'О', Advance: 'А', Copy: 'К', Proforma: 'Р', Sale: 'П', Refund: 'Р' };

export function lazniVpfr(o: Awaited<ReturnType<typeof okruzenje>>, ponasanje: (post: number) => Ponasanje = () => ({})) {
  const racuni: { requestId: string; broj: string; potpisanU: number; tip: string; telo: ReturnType<typeof odgovorIzdat> }[] = [];
  let n = 0;
  o.http.uvek((z) => {
    const sad = o.sat.sad().getTime();
    if (z.metod === 'GET' && !z.url.includes('/invoices/')) return json(200, ODGOVOR_STATUS);
    if (z.metod === 'GET') {
      const poslednji = racuni.filter((r) => r.requestId === z.zaglavlja['RequestId'] && r.potpisanU <= sad).at(-1);
      return poslednji ? json(200, poslednji.telo) : json(200, 'null');
    }
    const p = ponasanje(++n);
    const telo = JSON.parse(z.telo ?? '{}') as { invoiceType: string; transactionType: string; items: { totalAmount: number }[] };
    const ekstenzija = `${SLOVO[telo.invoiceType]}${SLOVO[telo.transactionType]}`;
    const odg = odgovorIzdat({
      invoiceNumber: `AB12CD34-AB12CD34-${n}`,
      totalAmount: Math.round(telo.items.reduce((s, i) => s + i.totalAmount * 100, 0)) / 100,
      invoiceCounter: `${n}/${n}${ekstenzija}`,
      invoiceCounterExtension: ekstenzija,
    });
    racuni.push({ requestId: z.zaglavlja['RequestId'] ?? '', broj: odg.invoiceNumber, potpisanU: sad + (p.potpisPosleMs ?? 0), tip: `${telo.invoiceType}/${telo.transactionType}`, telo: odg });
    if (p.odgovor === 'timeout') return new HttpGreska('posle_slanja', 'timeout', 'rok za odgovor je istekao');
    if (p.odgovor === '503') return json(503, {});
    if (p.odgovor === 'tls_posle') return new HttpGreska('posle_slanja', 'tls', 'bad record mac');
    if (p.odgovor === 'pre_slanja') return new HttpGreska('pre_slanja', 'mreza', 'pogrešno označeno');
    return json(200, odg);
  });
  return {
    racuni,
    /** Svi računi koje PU na kraju ima (i oni koji se potpisuju sa kašnjenjem). */
    svi: (tip?: string) => racuni.filter((r) => !tip || r.tip === tip).map((r) => r.broj),
  };
}
