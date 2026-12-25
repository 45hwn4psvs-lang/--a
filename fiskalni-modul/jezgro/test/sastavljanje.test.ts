import { describe, expect, it } from 'vitest';
import { sastaviRacun, porezIzBruto, poreziPoOznaci, type Tabele } from '../src/racun/sastavljanje.js';
import { rasporediPopust } from '../src/racun/popust.js';
import { proveriKupca } from '../src/racun/kupac.js';
import { para, parseDinari } from '../src/domen/novac.js';
import { parseKolicina } from '../src/domen/kolicina.js';
import { VrstaPlacanja, type PoreskeStope } from '../src/domen/tipovi.js';
import type { ZahtevZaRacun } from '../src/domen/zahtev.js';
import { emostMesto } from './fiksture.js';

import { D, STOPE, TABELE, zahtev } from './fiksture/racun.js';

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

  it('sandbox (proba) šalje traženu vrstu, ne pretvara u Training (uzorci R-031)', () => {
    const r = sastaviRacun(zahtev(), emostMesto(), STOPE, TABELE, NORMAL);
    expect(r.ok && r.racun.vrsta).toBe('Normal');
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


describe('cena bez popusta ostaje kakva je zadata (sandbox U-02)', () => {
  it('0,333 × 99,99: cena 99,99, ukupno 33,30, jedna stavka', () => {
    const z = zahtev({
      stavke: [{ naziv: 'Traka bordura m', kolicina: parseKolicina('0.333'), cena: parseDinari('99.99'), pimOznaka: 'S20' }],
      placanja: [{ naziv: 'Kartica (banka)', iznos: parseDinari('33.30') }],
      ocekivaniIznos: parseDinari('33.30'),
    });
    const r = sastaviRacun(z, PROD, STOPE, TABELE, NORMAL);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.racun.stavke).toHaveLength(1);
    expect(r.racun.stavke[0]!.cena).toBe(parseDinari('99.99'));
    expect(r.racun.stavke[0]!.ukupno).toBe(parseDinari('33.30'));
  });
});

describe('porez po oznaci kao V-PFR (sandbox 2026-12-25)', () => {
  const Ж = { oznaka: 'Ж', stopa: 1900 } as never;
  const F = { oznaka: 'F', stopa: 1100 } as never;
  const A = { oznaka: 'A', stopa: 1000 } as never;
  const porez = (st: { ukupno: string; stopa: never }[]) =>
    poreziPoOznaci(st.map((s) => ({ ukupno: parseDinari(s.ukupno), stopa: s.stopa })))[0]!.porez;
  it('50,00 po 11 % → 4,96 (4,9550 pa 2 decimale), ne 4,95', () => expect(porez([{ ukupno: '50.00', stopa: F }])).toBe(parseDinari('4.96')));
  it('1.600,00 po 10 % → 145,45', () => expect(porez([{ ukupno: '1600.00', stopa: A }])).toBe(parseDinari('145.45')));
  it('475,03 i 475,95 po 19 % → 75,85 i 75,99', () => {
    expect(porez([{ ukupno: '475.03', stopa: Ж }])).toBe(parseDinari('75.85'));
    expect(porez([{ ukupno: '475.95', stopa: Ж }])).toBe(parseDinari('75.99'));
  });
  it('1490 + 1490 + 350 i 2 × 1490 + 350 po 19 % → 531,68', () => {
    expect(porez([{ ukupno: '1490.00', stopa: Ж }, { ukupno: '1490.00', stopa: Ж }, { ukupno: '350.00', stopa: Ж }])).toBe(parseDinari('531.68'));
    expect(porez([{ ukupno: '2980.00', stopa: Ж }, { ukupno: '350.00', stopa: Ж }])).toBe(parseDinari('531.68'));
  });
  it('14.500,00 po 19 % → 2.315,13; 2 × 1.200 → 383,19', () => {
    expect(porez([{ ukupno: '14500.00', stopa: Ж }])).toBe(parseDinari('2315.13'));
    expect(porez([{ ukupno: '2400.00', stopa: Ж }])).toBe(parseDinari('383.19'));
  });
});
