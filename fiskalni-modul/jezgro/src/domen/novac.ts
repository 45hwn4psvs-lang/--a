import { FiskalnaGreska } from './greske.js';

/** Iznos u celim parama (1 dinar = 100 para). Nikad float. */
export type Para = number & { readonly __para: unique symbol };

export function para(n: number): Para {
  if (!Number.isSafeInteger(n)) {
    throw new FiskalnaGreska('PREKORACENJE', `iznos nije siguran ceo broj para: ${n}`);
  }
  return n as Para;
}

export const NULA: Para = para(0);

/** Deli a/b (b > 0) i zaokružuje half-up, za negativne „od nule“. Radi sa BigInt-om. */
export function podeliZaokruzi(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new FiskalnaGreska('NEISPRAVAN_IZNOS', 'delilac mora biti pozitivan');
  const neg = a < 0n;
  const abs = neg ? -a : a;
  const q = abs / b;
  const r = abs % b;
  const z = r * 2n >= b ? q + 1n : q;
  return neg ? -z : z;
}

export function izBigInt(n: bigint): Para {
  if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new FiskalnaGreska('PREKORACENJE', `iznos van opsega: ${n}`);
  }
  return para(Number(n));
}

const DECIMALNI = /^([+-])?(\d+)(?:[.,](\d+))?$/;

/**
 * Decimalni zapis („10,267“, „5.1“, „-3“) u pare, half-up na paru.
 * Prihvata i zarez i tačku kao decimalni znak, bez separatora hiljada.
 */
export function parseDinari(tekst: string): Para {
  const m = DECIMALNI.exec(tekst.trim());
  if (!m) throw new FiskalnaGreska('NEISPRAVAN_IZNOS', `nije decimalni broj: "${tekst}"`);
  const [, znak, ceo = '0', dec = ''] = m;
  const imenilac = 10n ** BigInt(dec.length);
  const brojilac = BigInt(ceo + dec) * 100n;
  let p = podeliZaokruzi(brojilac, imenilac);
  if (znak === '-') p = -p;
  return izBigInt(p);
}

/** Pare u decimalni zapis sa tačkom i tačno dve decimale („10.27“). */
export function uDecimalni(iznos: Para): string {
  const neg = iznos < 0;
  const abs = Math.abs(iznos);
  const din = Math.floor(abs / 100);
  const p = abs % 100;
  return `${neg ? '-' : ''}${din}.${p.toString().padStart(2, '0')}`;
}

/** Za prikaz u porukama i testovima: „10,27“. */
export function uTekst(iznos: Para): string {
  return uDecimalni(iznos).replace('.', ',');
}

export function saberi(...iznosi: Para[]): Para {
  let z = 0n;
  for (const i of iznosi) z += BigInt(i);
  return izBigInt(z);
}

export function oduzmi(a: Para, b: Para): Para {
  return izBigInt(BigInt(a) - BigInt(b));
}

export function negativ(a: Para): Para {
  return para(-a);
}
