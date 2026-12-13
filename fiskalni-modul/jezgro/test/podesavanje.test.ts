import { describe, expect, it } from 'vitest';
import { proveriPodesavanje, zahtevajIspravnoPodesavanje } from '../src/domen/podesavanje.js';
import { statusIzStanja } from '../src/domen/tipovi.js';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { emostMesto, minimaxMesto, pravilo, SVE_OSTALO } from './fiksture.js';

const kodovi = (r: { greske: { kod: string }[] }) => r.greske.map((g) => g.kod);

describe('proveriPodesavanje', () => {
  it('ispravno podešavanje', () => {
    const r = proveriPodesavanje(
      [emostMesto(), minimaxMesto()],
      [pravilo({ redniBroj: 1, kanal: 'pos', cilj: 'salon-k1' }), pravilo({ redniBroj: 2, cilj: 'mmx-web', kanal: 'sajt' }), SVE_OSTALO],
      undefined,
    );
    expect(r.ispravno).toBe(true);
    expect(r.upozorenja).toEqual([]);
  });

  it('dupli id i redni broj', () => {
    const r = proveriPodesavanje([emostMesto(), emostMesto()], [pravilo({ redniBroj: 1, cilj: 'salon-k1', kanal: 'pos' }), pravilo({ redniBroj: 1, cilj: 'salon-k1', kanal: 'sajt' }), SVE_OSTALO], undefined);
    expect(kodovi(r)).toEqual(expect.arrayContaining(['dupli_id_mesta', 'dupli_redni_broj']));
  });

  it('pravilo na nepostojeće mesto', () => {
    const r = proveriPodesavanje([emostMesto()], [pravilo({ redniBroj: 1, cilj: 'nema', kanal: 'pos' }), SVE_OSTALO], undefined);
    expect(kodovi(r)).toContain('nepoznato_mesto');
  });

  it('poslednje pravilo mora biti „sve ostalo → za pregled“', () => {
    expect(kodovi(proveriPodesavanje([emostMesto()], [pravilo({ redniBroj: 1, cilj: 'salon-k1', kanal: 'pos' })], undefined))).toContain('nema_sve_ostalo');
    expect(kodovi(proveriPodesavanje([emostMesto()], [pravilo({ redniBroj: 1, cilj: 'salon-k1' })], undefined))).toContain('sve_ostalo_nije_za_pregled');
  });

  it('L-PFR je odbijen', () => {
    const r = proveriPodesavanje([emostMesto({ pfr: 'l-pfr' })], [SVE_OSTALO], undefined);
    expect(kodovi(r)).toContain('lpfr_uskoro');
  });

  it('produkcija bez rešenja PU je upozorenje (zaključano)', () => {
    const r = proveriPodesavanje([emostMesto({ okruzenje: 'produkcija' })], [SVE_OSTALO], undefined);
    expect(r.ispravno).toBe(true);
    expect(r.upozorenja.map((u) => u.kod)).toEqual(['mesto_zakljucano']);
    const sa = proveriPodesavanje([emostMesto({ okruzenje: 'produkcija' })], [SVE_OSTALO], { broj: '1', ibEsir: '2', verzija: '1.0' });
    expect(sa.upozorenja).toEqual([]);
  });

  it('zahtevaj baca NEISPRAVNO_PODESAVANJE', () => {
    try {
      zahtevajIspravnoPodesavanje([emostMesto()], []);
      expect.unreachable();
    } catch (e) {
      expect(jeFiskalnaGreska(e, 'NEISPRAVNO_PODESAVANJE')).toBe(true);
    }
  });
});

describe('status iz stanja', () => {
  it('preslikavanje', () => {
    expect(statusIzStanja('FISCALIZED')).toBe('izdat');
    expect(statusIzStanja('NOT_FISCALIZED')).toBe('u_obradi');
    expect(statusIzStanja('RECONCILING')).toBe('ishod_nepoznat');
    expect(statusIzStanja('ZA_PREGLED')).toBe('za_pregled');
    expect(statusIzStanja('REJECTED')).toBe('odbijen');
  });
});
