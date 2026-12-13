import { describe, expect, it } from 'vitest';
import { sastaviRacun, porezIzBruto, type Tabele } from '../src/racun/sastavljanje.js';
import { rasporediPopust } from '../src/racun/popust.js';
import { proveriKupca } from '../src/racun/kupac.js';
import { para, parseDinari } from '../src/domen/novac.js';
import { parseKolicina } from '../src/domen/kolicina.js';
import { VrstaPlacanja, type PoreskeStope } from '../src/domen/tipovi.js';
import type { ZahtevZaRacun } from '../src/domen/zahtev.js';
import { emostMesto } from './fiksture.js';

const D = new Date('2026-12-12T13:32:07Z');
export const STOPE: PoreskeStope = {
  preuzeto: D,
  stope: [
    { oznaka: 'Ђ', stopa: 2000, naziv: 'О-ПДВ', kategorija: 'ECAL', vaziOd: new Date('2026-01-01') },
    { oznaka: 'Е', stopa: 1000, naziv: 'П-ПДВ', kategorija: 'ECAL', vaziOd: new Date('2026-01-01') },
  ],
};
export const TABELE: Tabele = {
  pim: { S20: 'Ђ', S10: 'Е' },
  placanja: { 'Kartica (banka)': VrstaPlacanja.Card, Cash: VrstaPlacanja.Cash },
  rezim: 'standardni',
};
export function zahtev(p: Partial<ZahtevZaRacun> = {}): ZahtevZaRacun {
  return {
    kljucIdempotentnosti: 'k1',
    prodavnica: 'tapete',
    kanal: 'pos',
    lokacija: 'salon',
    porudzbina: 'ORD-01RS010703-1012',
    vremeOdluke: D,
    kasir: 'Jelena Marković',
    stavke: [
      { naziv: 'Procuratie con vista 114/8016 kom', kolicina: parseKolicina('2'), cena: parseDinari('14500'), pimOznaka: 'S20' },
      { naziv: 'Lepak za tapete 1 kg kom', kolicina: parseKolicina('1'), cena: parseDinari('1200'), pimOznaka: 'S20' },
    ],
    placanja: [{ naziv: 'Kartica (banka)', iznos: parseDinari('30200') }],
    ocekivaniIznos: parseDinari('30200'),
    napomena: 'ORD-01RS010703-1012',
    ...p,
  };
}
const PROD = emostMesto({ okruzenje: 'produkcija' });
const NORMAL = { vrsta: 'Normal', transakcija: 'Sale' } as const;

describe('sastavljanje računa', () => {
  it('osnovni račun: zbir i porez po oznaci', () => {
    const r = sastaviRacun(zahtev(), PROD, STOPE, TABELE, NORMAL);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.racun.ukupno).toBe(3020000);
    expect(r.racun.porezi).toEqual([{ oznaka: 'Ђ', stopa: 2000, osnovica: 2516667, porez: 503333 }]);
    expect(r.racun.vrsta).toBe('Normal');
  });

  it('proba → Training', () => {
    const r = sastaviRacun(zahtev(), emostMesto(), STOPE, TABELE, NORMAL);
    expect(r.ok && r.racun.vrsta).toBe('Training');
  });

  it('popust 10,00 na tri stavke sa ostatkom', () => {
    expect(rasporediPopust([para(333), para(333), para(334)], para(1000))).toEqual([333, 333, 334]);
    expect(rasporediPopust([para(100), para(100), para(100)], para(100))).toEqual([34, 33, 33]);
    const z = rasporediPopust([para(1), para(2), para(7)], para(5));
    expect(z.reduce((a, b) => a + b, 0)).toBe(5);
  });

  it('popust veći od zbira → za pregled', () => {
    const r = sastaviRacun(zahtev({ popust: parseDinari('40000') }), PROD, STOPE, TABELE, NORMAL);
    expect(!r.ok && r.razlozi[0]?.kod).toBe('neslaganje_iznosa');
  });

  it('mešani PDV sa popustom: porezi i zbir tačni do pare', () => {
    const r = sastaviRacun(
      zahtev({
        stavke: [
          { naziv: 'Tapeta kom', kolicina: parseKolicina('1'), cena: parseDinari('1000'), pimOznaka: 'S20' },
          { naziv: 'Knjiga kom', kolicina: parseKolicina('1'), cena: parseDinari('500'), pimOznaka: 'S10' },
        ],
        popust: parseDinari('100'),
        placanja: [{ naziv: 'Cash', iznos: parseDinari('1400') }],
        ocekivaniIznos: parseDinari('1400'),
      }),
      PROD, STOPE, TABELE, NORMAL,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.racun.stavke.map((s) => s.ukupno)).toEqual([93333, 46667]);
    expect(r.racun.porezi.map((p) => [p.oznaka, p.porez])).toEqual([['Ђ', porezIzBruto(para(93333), 2000)], ['Е', porezIzBruto(para(46667), 1000)]]);
  });

  it('podela stavke kad cena posle popusta nije tačna u parama', () => {
    const r = sastaviRacun(
      zahtev({
        stavke: [{ naziv: 'Rolna kom', kolicina: parseKolicina('3'), cena: parseDinari('100'), pimOznaka: 'S20' }],
        popust: parseDinari('0,01'),
        placanja: [{ naziv: 'Cash', iznos: parseDinari('299,99') }],
        ocekivaniIznos: parseDinari('299,99'),
      }),
      PROD, STOPE, TABELE, NORMAL,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.racun.stavke.map((s) => [s.kolicina, s.cena, s.ukupno])).toEqual([[2000, 9999, 19998], [1000, 10001, 10001]]);
  });

  it('neslaganje od jedne pare se ne izdaje', () => {
    const r = sastaviRacun(zahtev({ ocekivaniIznos: parseDinari('30200,01') }), PROD, STOPE, TABELE, NORMAL);
    expect(!r.ok && r.razlozi.map((x) => x.kod)).toEqual(['neslaganje_iznosa']);
    const r2 = sastaviRacun(zahtev({ placanja: [{ naziv: 'Kartica (banka)', iznos: parseDinari('30199,99') }] }), PROD, STOPE, TABELE, NORMAL);
    expect(r2.ok).toBe(false);
  });

  it('stavka bez stope i nepoznato plaćanje se skupljaju zajedno', () => {
    const r = sastaviRacun(
      zahtev({ stavke: [{ naziv: 'X kom', kolicina: parseKolicina('1'), cena: parseDinari('10') }], placanja: [{ naziv: 'IPS', iznos: parseDinari('10') }], ocekivaniIznos: parseDinari('10') }),
      PROD, STOPE, TABELE, NORMAL,
    );
    expect(!r.ok && r.razlozi.map((x) => x.kod)).toEqual(['stavka_bez_stope', 'nepoznato_placanje']);
  });
});

describe('kupac', () => {
  it('poznate šifre', () => {
    expect(proveriKupca({ buyerId: '10:123456789' })).toEqual({ buyerId: '10:123456789' });
    expect(proveriKupca({ buyerId: '20:AB12345', buyerCostCenterId: ' ' })).toEqual({ buyerId: '20:AB12345' });
    expect(() => proveriKupca({ buyerId: '10:12345' })).toThrow();
    expect(() => proveriKupca({ buyerId: '99:1' })).toThrow();
  });
});
