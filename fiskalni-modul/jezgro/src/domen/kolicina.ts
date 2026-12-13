import { FiskalnaGreska } from './greske.js';
import { izBigInt, podeliZaokruzi, type Para } from './novac.js';

/** Količina u hiljaditim delovima (najviše 3 decimale): 1,5 kom = 1500. */
export type Kolicina = number & { readonly __kolicina: unique symbol };

export const JEDAN_KOMAD = 1000 as Kolicina;

export function kolicina(hiljaditih: number): Kolicina {
  if (!Number.isSafeInteger(hiljaditih)) {
    throw new FiskalnaGreska('NEISPRAVNA_KOLICINA', `količina nije ceo broj hiljaditih: ${hiljaditih}`);
  }
  return hiljaditih as Kolicina;
}

const DECIMALNI = /^(\d+)(?:[.,](\d{1,3}))?$/;

/** „0,123“ → 123; više od 3 decimale nije dozvoljeno. */
export function parseKolicina(tekst: string): Kolicina {
  const m = DECIMALNI.exec(tekst.trim());
  if (!m) throw new FiskalnaGreska('NEISPRAVNA_KOLICINA', `neispravna količina: "${tekst}"`);
  const [, ceo = '0', dec = ''] = m;
  return kolicina(Number(ceo) * 1000 + Number(dec.padEnd(3, '0')));
}

export function uDecimalnuKolicinu(k: Kolicina): string {
  const ceo = Math.floor(Math.abs(k) / 1000);
  const dec = (Math.abs(k) % 1000).toString().padStart(3, '0').replace(/0+$/, '');
  return `${k < 0 ? '-' : ''}${ceo}${dec ? '.' + dec : ''}`;
}

/** Ukupno stavke = količina × jedinična cena, half-up na paru. */
export function pomnozi(k: Kolicina, cena: Para): Para {
  return izBigInt(podeliZaokruzi(BigInt(k) * BigInt(cena), 1000n));
}

export function jeCeoBroj(k: Kolicina): boolean {
  return k % 1000 === 0;
}
