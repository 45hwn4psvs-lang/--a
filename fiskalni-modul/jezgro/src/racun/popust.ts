import { FiskalnaGreska } from '../domen/greske.js';
import { izBigInt, type Para } from '../domen/novac.js';

/**
 * Raspoređuje popust po stavkama srazmerno ukupnim iznosima, metodom najvećeg ostatka.
 * Determinisano (jednaki ostaci → raniji red), zbir tačno = popust, nijedna stavka ispod nule.
 */
export function rasporediPopust(ukupnoPoStavci: Para[], popust: Para): Para[] {
  if (popust < 0) throw new FiskalnaGreska('NEISPRAVAN_IZNOS', 'popust ne sme biti negativan');
  const zbir = ukupnoPoStavci.reduce((z, u) => z + BigInt(u), 0n);
  const P = BigInt(popust);
  if (P > zbir) throw new FiskalnaGreska('NEISPRAVAN_IZNOS', 'popust je veći od zbira stavki');
  if (P === 0n || zbir === 0n) return ukupnoPoStavci.map(() => izBigInt(0n));
  const delovi = ukupnoPoStavci.map((u, i) => {
    const b = BigInt(u) * P;
    return { i, ceo: b / zbir, ostatak: b % zbir };
  });
  let preostalo = P - delovi.reduce((z, d) => z + d.ceo, 0n);
  const poOstatku = [...delovi].sort((a, b) => (a.ostatak === b.ostatak ? a.i - b.i : a.ostatak > b.ostatak ? -1 : 1));
  for (const d of poOstatku) {
    if (preostalo === 0n) break;
    d.ceo += 1n;
    preostalo -= 1n;
  }
  return delovi.map((d) => izBigInt(d.ceo));
}
