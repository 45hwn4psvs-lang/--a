import { uTekst, type Para } from '../domen/novac.js';
import type { RazlogZaPregled } from '../domen/tipovi.js';

/** Do pare: razlika od jedne pare je neslaganje. */
export function proveriDoPare(nase: Para, ocekivano: Para, sta: string): RazlogZaPregled | undefined {
  if (nase === ocekivano) return undefined;
  return { kod: 'neslaganje_iznosa', detalj: `${sta}: ${uTekst(nase)} umesto ${uTekst(ocekivano)}.` };
}
