import type { Kanal, Stampa, VrstaRacuna } from './tipovi.js';

export const ZA_PREGLED = 'za_pregled' as const;

/** Pravilo rutiranja: prazno polje = „bilo koje“. Važi prvo koje odgovara. */
export interface Pravilo {
  redniBroj: number;
  prodavnica?: string;
  kanal?: Kanal;
  lokacija?: string;
  vrstaRacuna?: VrstaRacuna;
  cilj: string | typeof ZA_PREGLED;
  stampa: Stampa;
  vaziOd: Date;
}

export function jeSveOstalo(p: Pravilo): boolean {
  return !p.prodavnica && !p.kanal && !p.lokacija && !p.vrstaRacuna;
}
