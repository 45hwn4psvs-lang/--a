import type { EmostMesto, MinimaxMesto } from '../src/domen/fiskalno-mesto.js';
import type { Pravilo } from '../src/domen/pravilo.js';

export const FIRMA = { pib: '100000000', naziv: 'PRIMER DOO' };

export function emostMesto(p: Partial<EmostMesto> = {}): EmostMesto {
  return {
    id: 'salon-k1',
    naziv: 'Salon Beograd · kasa 1',
    firma: FIRMA,
    sistem: 'emost',
    poslovniProstor: 'SALON-01',
    uredjaj: 'K1',
    pfr: 'v-pfr',
    okruzenje: 'proba',
    sertifikatRef: 'sert/salon-k1',
    vpfrUrl: 'https://vpfr.test.invalid',
    jid: 'AB12CD34',
    sertifikatVaziDo: new Date('2027-01-02T00:00:00Z'),
    ...p,
  };
}

export function minimaxMesto(p: Partial<MinimaxMesto> = {}): MinimaxMesto {
  return {
    id: 'mmx-web',
    naziv: 'Minimax · Internet',
    firma: FIRMA,
    sistem: 'minimax',
    nalog: 'nalog-1',
    organizacija: 'org-1',
    blagajna: 'WEB',
    ...p,
  };
}

export const RANIJE = new Date('2020-01-01T00:00:00Z');

export function pravilo(p: Partial<Pravilo> & Pick<Pravilo, 'redniBroj' | 'cilj'>): Pravilo {
  return { stampa: 'a4', vaziOd: RANIJE, ...p };
}

export const SVE_OSTALO = pravilo({ redniBroj: 999, cilj: 'za_pregled' });
