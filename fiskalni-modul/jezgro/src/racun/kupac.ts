import { FiskalnaGreska } from '../domen/greske.js';
import type { Kupac } from '../domen/zahtev.js';

/**
 * Šifre identifikacije kupca (`šifra:broj`). Samo poznate šifre; ostale se odbijaju.
 * TODO(pravno): pun šifarnik PU (strana lica, poljoprivrednici, izbeglice…).
 */
const SIFRE: Record<string, RegExp> = {
  '10': /^\d{9}$/, // PIB
  '11': /^\d{13}$/, // JMBG
  '12': /^\d{9}:\d{5}$/, // PIB:JBKJS
  '20': /^[0-9A-Za-z]{5,20}$/, // broj lične karte
  '30': /^[0-9A-Za-z]{5,20}$/, // broj pasoša
};

export function proveriKupca(k: Kupac): Kupac {
  const id = k.buyerId.trim();
  const i = id.indexOf(':');
  const sifra = i > 0 ? id.slice(0, i) : '';
  const broj = i > 0 ? id.slice(i + 1) : '';
  const obrazac = SIFRE[sifra];
  if (!obrazac || !obrazac.test(broj)) {
    throw new FiskalnaGreska('NEISPRAVAN_KUPAC', `ID kupca nije u obliku šifra:broj ili šifra nije poznata: "${id}"`);
  }
  const cc = k.buyerCostCenterId?.trim();
  return cc ? { buyerId: id, buyerCostCenterId: cc } : { buyerId: id };
}
