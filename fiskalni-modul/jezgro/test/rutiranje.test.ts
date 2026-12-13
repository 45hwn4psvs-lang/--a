import { describe, expect, it } from 'vitest';
import { izaberiFiskalnoMesto, type UlazRutiranja } from '../src/rutiranje/pravila.js';
import { emostMesto, minimaxMesto, pravilo, SVE_OSTALO } from './fiksture.js';

const MESTA = [emostMesto(), minimaxMesto(), minimaxMesto({ id: 'mmx-ns', naziv: 'Minimax · Novi Sad', blagajna: 'NS' })];
const PROMENA = new Date('2026-12-15T00:00:00Z');
const PRAVILA = [
  pravilo({ redniBroj: 1, prodavnica: 'tapete', kanal: 'pos', lokacija: 'salon', cilj: 'salon-k1', stampa: 'termalno-80', vaziOd: PROMENA }),
  pravilo({ redniBroj: 2, prodavnica: 'tapete', kanal: 'pos', lokacija: 'ns', cilj: 'mmx-ns' }),
  pravilo({ redniBroj: 3, prodavnica: 'tapete', cilj: 'mmx-web', stampa: 'a4' }),
  SVE_OSTALO,
];
const ulaz = (u: Partial<UlazRutiranja> = {}): UlazRutiranja => ({
  prodavnica: 'tapete', kanal: 'pos', lokacija: 'salon', vrstaRacuna: 'Normal', vremeOdluke: new Date('2026-12-20T10:00:00Z'), ...u,
});
const mestoId = (r: ReturnType<typeof izaberiFiskalnoMesto>) => (r.ok ? r.mesto.id : r.razlog.kod);

describe('rutiranje', () => {
  it('prvo pravilo koje odgovara pobeđuje', () => {
    const r = izaberiFiskalnoMesto(ulaz(), PRAVILA, MESTA, undefined);
    expect(mestoId(r)).toBe('salon-k1');
    expect(r.ok && r.stampa).toBe('termalno-80');
    expect(r.ok && r.pravilo).toBe(1);
  });

  it('redosled ide po rednom broju, ne po redosledu u nizu', () => {
    expect(mestoId(izaberiFiskalnoMesto(ulaz(), [...PRAVILA].reverse(), MESTA, undefined))).toBe('salon-k1');
  });

  it('džoker polja: prodavnica bez kanala i lokacije', () => {
    expect(mestoId(izaberiFiskalnoMesto(ulaz({ kanal: 'sajt', lokacija: undefined }), PRAVILA, MESTA, undefined))).toBe('mmx-web');
    expect(mestoId(izaberiFiskalnoMesto(ulaz({ lokacija: 'ns' }), PRAVILA, MESTA, undefined))).toBe('mmx-ns');
  });

  it('važi od: pre promene salon ide na Minimax', () => {
    expect(mestoId(izaberiFiskalnoMesto(ulaz({ vremeOdluke: new Date('2026-12-14T10:00:00Z') }), PRAVILA, MESTA, undefined))).toBe('mmx-web');
  });

  it('sve ostalo → za pregled', () => {
    expect(mestoId(izaberiFiskalnoMesto(ulaz({ prodavnica: 'druga' }), PRAVILA, MESTA, undefined))).toBe('nema_pravila');
  });

  it('avans i konačni na istom mestu i posle promene pravila', () => {
    const avansPre = izaberiFiskalnoMesto(ulaz({ vremeOdluke: new Date('2026-12-14T10:00:00Z'), vrstaRacuna: 'Advance' }), PRAVILA, MESTA, undefined);
    expect(mestoId(avansPre)).toBe('mmx-web');
    const konacniPosle = izaberiFiskalnoMesto(ulaz(), PRAVILA, MESTA, undefined, { fiskalnoMestoId: 'mmx-web' });
    expect(mestoId(konacniPosle)).toBe('mmx-web');
  });

  it('mesto lanca više ne postoji → za pregled', () => {
    expect(mestoId(izaberiFiskalnoMesto(ulaz(), PRAVILA, MESTA, undefined, { fiskalnoMestoId: 'obrisano' }))).toBe('nema_pravila');
  });

  it('zaključano mesto (produkcija bez rešenja)', () => {
    const mesta = [emostMesto({ okruzenje: 'produkcija' }), minimaxMesto()];
    expect(mestoId(izaberiFiskalnoMesto(ulaz(), PRAVILA, mesta, undefined))).toBe('mesto_zakljucano');
    expect(mestoId(izaberiFiskalnoMesto(ulaz(), PRAVILA, mesta, { broj: '1', ibEsir: 'X', verzija: '1' }))).toBe('salon-k1');
  });

  it('vrsta računa u pravilu', () => {
    const pr = [pravilo({ redniBroj: 1, vrstaRacuna: 'Advance', cilj: 'mmx-web' }), pravilo({ redniBroj: 2, cilj: 'salon-k1', prodavnica: 'tapete' }), SVE_OSTALO];
    expect(mestoId(izaberiFiskalnoMesto(ulaz({ vrstaRacuna: 'Advance' }), pr, MESTA, undefined))).toBe('mmx-web');
    expect(mestoId(izaberiFiskalnoMesto(ulaz(), pr, MESTA, undefined))).toBe('salon-k1');
  });
});
