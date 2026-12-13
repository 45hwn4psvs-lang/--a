import { describe, expect, it } from 'vitest';
import { para, parseDinari, uDecimalni, uTekst, saberi, oduzmi } from '../src/domen/novac.js';
import { parseKolicina, pomnozi, uDecimalnuKolicinu, jeCeoBroj } from '../src/domen/kolicina.js';
import { isoBeograd, pomakMinuta } from '../src/domen/vreme.js';
import { jeFiskalnaGreska } from '../src/domen/greske.js';

describe('novac', () => {
  it('primeri zaokruživanja iz PU dokumenta', () => {
    expect(uTekst(parseDinari('5,1'))).toBe('5,10');
    expect(uTekst(parseDinari('10,267'))).toBe('10,27');
    expect(uTekst(parseDinari('20,143'))).toBe('20,14');
    expect(uTekst(pomnozi(parseKolicina('0,123'), parseDinari('9,90')))).toBe('1,22');
  });

  it('half-up na tačnoj polovini', () => {
    expect(parseDinari('1,005')).toBe(101);
    expect(parseDinari('1,004')).toBe(100);
    expect(parseDinari('-1,005')).toBe(-101);
  });

  it('nula i negativni iznosi', () => {
    expect(parseDinari('0')).toBe(0);
    expect(parseDinari('-14500')).toBe(-1450000);
    expect(uDecimalni(para(-1450000))).toBe('-14500.00');
    expect(uDecimalni(para(5))).toBe('0.05');
  });

  it('sabiranje i oduzimanje ostaju celi brojevi', () => {
    expect(saberi(para(10), para(20), para(-5))).toBe(25);
    expect(oduzmi(para(10), para(30))).toBe(-20);
  });

  it('neispravan zapis i prekoračenje bacaju grešku', () => {
    expect(() => parseDinari('1.000,00')).toThrow();
    expect(() => parseDinari('abc')).toThrow();
    try {
      para(Number.MAX_SAFE_INTEGER + 2);
      expect.unreachable();
    } catch (e) {
      expect(jeFiskalnaGreska(e, 'PREKORACENJE')).toBe(true);
    }
    expect(() => saberi(para(Number.MAX_SAFE_INTEGER), para(1))).toThrow();
  });
});

describe('količina', () => {
  it('najviše tri decimale', () => {
    expect(parseKolicina('2')).toBe(2000);
    expect(parseKolicina('1,5')).toBe(1500);
    expect(() => parseKolicina('0,1234')).toThrow();
    expect(uDecimalnuKolicinu(parseKolicina('1,500'))).toBe('1.5');
    expect(jeCeoBroj(parseKolicina('3'))).toBe(true);
    expect(jeCeoBroj(parseKolicina('0,5'))).toBe(false);
  });

  it('množenje bez float grešaka', () => {
    expect(pomnozi(parseKolicina('2'), parseDinari('14500'))).toBe(2900000);
    expect(pomnozi(parseKolicina('3'), parseDinari('0,1'))).toBe(30);
    expect(pomnozi(parseKolicina('0,333'), parseDinari('0,15'))).toBe(5);
  });
});

describe('vreme', () => {
  it('pomak +01:00 zimi i +02:00 leti', () => {
    expect(pomakMinuta(new Date('2026-12-12T13:32:07Z'))).toBe(60);
    expect(pomakMinuta(new Date('2026-07-01T10:00:00Z'))).toBe(120);
    expect(isoBeograd(new Date('2026-12-12T13:32:07.123Z'))).toBe('2026-12-12T14:32:07.123+01:00');
    expect(isoBeograd(new Date('2026-07-01T22:30:00Z'))).toBe('2026-07-02T00:30:00.000+02:00');
  });
});
