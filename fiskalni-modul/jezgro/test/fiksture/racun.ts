import { parseDinari } from '../../src/domen/novac.js';
import { parseKolicina } from '../../src/domen/kolicina.js';
import { VrstaPlacanja, type PoreskeStope } from '../../src/domen/tipovi.js';
import type { ZahtevZaRacun } from '../../src/domen/zahtev.js';
import type { Tabele } from '../../src/racun/sastavljanje.js';

export const D = new Date('2026-12-12T13:32:07Z');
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
