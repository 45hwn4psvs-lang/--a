import type { Kanal, Transakcija, VrstaRacuna } from '../domen/tipovi.js';

/** Ko vodi zalihe za prodavnicu/lokaciju. Podešava e-most. */
export type Magacin = 'shopify' | 'emost' | 'minimax';

export interface UlazZaliha {
  provajder: 'emost' | 'minimax';
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  kanal: Kanal;
  magacin: Magacin;
}

/**
 * Da li događaj traži promenu zaliha (kod refundacije: vraćanje na stanje). Zaštita od duplog skidanja.
 * - izdao Minimax → ne (Minimax razdužuje sam);
 * - obuka, predračun, kopija → ne (nema prometa robe);
 * - avans → ne (roba još nije isporučena; razdužuje konačni račun);
 * - POS, a zalihe vodi Shopify → ne (Shopify POS je već skinuo);
 * - ostalo → da.
 * Kopija i avans nisu izričito u PR 2a: izabrana je bezbednija opcija.
 * TODO(e-most): sajt + magacin Shopify (Shopify skida i za internet porudžbine?).
 */
export function razduziZalihe(u: UlazZaliha): boolean {
  if (u.provajder === 'minimax') return false;
  if (u.vrsta === 'Training' || u.vrsta === 'Proforma' || u.vrsta === 'Copy' || u.vrsta === 'Advance') return false;
  if (u.kanal === 'pos' && u.magacin === 'shopify') return false;
  return true;
}
