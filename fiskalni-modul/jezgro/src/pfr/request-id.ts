import { createHash } from 'node:crypto';

/**
 * RequestId za PFR: isti ključ → uvek isti RequestId, samo cifre, najviše 32 znaka.
 * TODO(sandbox): da li V-PFR traži broj ili 32 hex znaka (AK „Zamke“); menja se samo ovde.
 */
export function requestIdIzKljuca(kljuc: string): string {
  const hex = createHash('sha256').update(kljuc, 'utf8').digest('hex');
  return BigInt('0x' + hex).toString(10).slice(0, 32);
}
