import { FiskalnaGreska } from '../domen/greske.js';
import type { RazlogZaPregled, StanjeObrade } from '../domen/tipovi.js';
import type { ZapisRacuna, ZapisToka } from '../domen/zapis.js';

/** Dozvoljeni prelazi (PR 4). FISCALIZED i REJECTED su krajnja stanja. */
const PRELAZI: Record<StanjeObrade, readonly StanjeObrade[]> = {
  RECEIVED: ['SUBMITTING', 'ZA_PREGLED'],
  SUBMITTING: ['FISCALIZED', 'REJECTED', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN'],
  NOT_FISCALIZED: ['SUBMITTING'],
  OUTCOME_UNKNOWN: ['RECONCILING'],
  RECONCILING: ['FISCALIZED', 'NOT_FISCALIZED'],
  // Zaustavljeno pre PFR-a: posle ispravke podešavanja isti ključ sme ponovo kroz pripremu.
  ZA_PREGLED: ['RECEIVED'],
  FISCALIZED: [],
  REJECTED: [],
};

export function dozvoljenPrelaz(iz: StanjeObrade, u: StanjeObrade): boolean {
  return PRELAZI[iz].includes(u);
}

export interface Prelaz {
  zapis: ZapisRacuna;
  tok: ZapisToka;
}

/**
 * Jedini način promene stanja: proverava tabelu, povećava verziju i pravi zapis u dnevniku.
 * `izmene` nose podatke koji idu uz prelaz (rezultat PFR-a, razlozi, sledeći pokušaj).
 */
export function prelaz(
  z: ZapisRacuna,
  u: StanjeObrade,
  sad: Date,
  dogadjaj: string,
  izmene: Partial<Omit<ZapisRacuna, 'id' | 'kljuc' | 'stanje' | 'verzija'>> = {},
  detalj?: string,
): Prelaz {
  if (!dozvoljenPrelaz(z.stanje, u)) {
    throw new FiskalnaGreska('NEDOZVOLJEN_PRELAZ', `Prelaz ${z.stanje} → ${u} nije dozvoljen.`, { zapisId: z.id });
  }
  const zapis: ZapisRacuna = { ...z, ...izmene, stanje: u, azuriran: sad, verzija: z.verzija + 1 };
  const tok: ZapisToka = { zapisId: z.id, vreme: sad, dogadjaj, izStanja: z.stanje, uStanje: u };
  if (detalj !== undefined) tok.detalj = detalj;
  return { zapis, tok };
}

export function dodajRazlog(postojeci: RazlogZaPregled[], r: RazlogZaPregled): RazlogZaPregled[] {
  return postojeci.some((x) => x.kod === r.kod && x.detalj === r.detalj) ? postojeci : [...postojeci, r];
}
