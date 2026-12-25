import { createHash, randomBytes } from 'node:crypto';

/**
 * RequestId za PFR: isti ključ → uvek isti RequestId, samo cifre, najviše 32 znaka.
 * TODO(sandbox): da li V-PFR traži broj ili 32 hex znaka (AK „Zamke“); menja se samo ovde.
 */
export function requestIdIzKljuca(kljuc: string): string {
  const hex = createHash('sha256').update(kljuc, 'utf8').digest('hex');
  return BigInt('0x' + hex).toString(10).slice(0, 32);
}

/** RequestId jednog pokušaja: jedinstven po organizaciji, UID-u mesta, ključu, zapisu i rednom broju. */
export function requestIdZaPokusaj(organizationId: string, uid: string, kljuc: string, zapisId: string, pokusaj: number): string {
  return requestIdIzKljuca(JSON.stringify([organizationId, uid, kljuc, zapisId, pokusaj]));
}

/** Id zapisa sa servera: 128 nasumičnih bita kao najviše 32 cifre. */
export function noviIdZapisa(): string {
  return BigInt('0x' + randomBytes(16).toString('hex')).toString(10).slice(0, 32);
}
