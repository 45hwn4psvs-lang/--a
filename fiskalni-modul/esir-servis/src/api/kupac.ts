import type { Kupac } from '@e-most/fiskalno-jezgro';
import { ApiProblem } from './errors.js';

/**
 * ID kupca po šifarniku PU (R-044), oblik `šifra:broj`, najviše 20 znakova (R-042). `null`: šifra je u šifarniku,
 * ali je jezgro još ne prihvata (ni pri refundaciji), pa se odbija odmah i jasno.
 */
const SIFRE_KUPCA: Record<string, RegExp | null> = {
  '10': /^\d{9}$/, // PIB
  '11': /^\d{13}$/, // JMBG
  '12': /^\d{9}:\d{5}$/, // PIB:JBKJS
  '20': /^[0-9A-Za-z]{5,17}$/, // lična karta
  '30': /^[0-9A-Za-z]{5,17}$/, // pasoš (strano fizičko lice)
  '13': null, '14': null, '15': null, '16': null, '21': null, '22': null, '23': null,
  '31': null, '32': null, '33': null, '34': null, '35': null, '36': null, '40': null,
};

/** Šifre opcionog polja kupca (R-046). 60 je za Promet Refundaciju, a polje se prima samo na Promet Prodaji (R-047). */
const SIFRE_POLJA = new Set(['20', '21', '30', '31', '32', '33', '50', '60']);
const KORPORATIVNA_KARTICA = '50';

function delovi(vrednost: string): [string, string] {
  const i = vrednost.indexOf(':');
  return i > 0 ? [vrednost.slice(0, i), vrednost.slice(i + 1)] : ['', ''];
}

export interface KupacApi {
  id: string;
  cost_center_id?: string | undefined;
}

export interface UslovKupca {
  /** Opciono polje kupca samo na Promet Prodaji (R-047). */
  dozvoljenoPolje: boolean;
  /** Načini plaćanja računa (za korporativnu karticu: samo vaučer). */
  placanja?: readonly { method: string }[];
}

export function kupacJezgra(k: KupacApi, uslov: UslovKupca): Kupac {
  const [sifra, broj] = delovi(k.id);
  const obrazac = SIFRE_KUPCA[sifra];
  if (obrazac === null) {
    throw new ApiProblem(422, 'buyer_code_unsupported', `Šifra ID kupca ${sifra} je u šifarniku PU, ali još nije podržana (podržane: 10, 11, 12, 20, 30).`);
  }
  if (!obrazac || !obrazac.test(broj)) {
    throw new ApiProblem(422, 'invalid_buyer', 'ID kupca mora biti u obliku šifra:broj po šifarniku PU, npr. 10:123456789.');
  }
  if (k.cost_center_id === undefined) return { buyerId: k.id };
  if (!uslov.dozvoljenoPolje) {
    throw new ApiProblem(422, 'cost_center_not_allowed', 'Opciono polje kupca (cost_center_id) postoji samo na Promet Prodaji.');
  }
  const [sifraPolja, vrednost] = delovi(k.cost_center_id);
  if (!SIFRE_POLJA.has(sifraPolja) || !vrednost.trim()) {
    throw new ApiProblem(422, 'invalid_cost_center', 'Opciono polje kupca mora biti šifra:broj sa šifrom 20, 21, 30, 31, 32, 33 ili 50.');
  }
  if (sifraPolja === '60') throw new ApiProblem(422, 'invalid_cost_center', 'Šifra 60 (period) važi samo za Promet Refundaciju i nije podržana.');
  if (sifraPolja === KORPORATIVNA_KARTICA && uslov.placanja?.some((p) => p.method !== 'voucher')) {
    throw new ApiProblem(422, 'invalid_cost_center', 'Uz korporativnu karticu (50) plaćanje je uvek voucher.');
  }
  return { buyerId: k.id, buyerCostCenterId: k.cost_center_id };
}
