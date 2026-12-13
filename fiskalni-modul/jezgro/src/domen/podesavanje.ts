import { FiskalnaGreska } from './greske.js';
import { jeZakljucano, type FiskalnoMesto, type ResenjePU } from './fiskalno-mesto.js';
import { jeSveOstalo, ZA_PREGLED, type Pravilo } from './pravilo.js';

export interface ProblemPodesavanja {
  kod:
    | 'dupli_id_mesta'
    | 'dupli_redni_broj'
    | 'nepoznato_mesto'
    | 'nema_sve_ostalo'
    | 'sve_ostalo_nije_za_pregled'
    | 'lpfr_uskoro'
    | 'mesto_zakljucano';
  detalj: string;
  mestoId?: string;
  redniBroj?: number;
}

export interface RezultatProvere {
  ispravno: boolean;
  /** Greške: podešavanje se ne sme sačuvati. */
  greske: ProblemPodesavanja[];
  /** Upozorenja: sme se sačuvati, ali e-most ih prikazuje (npr. zaključano mesto). */
  upozorenja: ProblemPodesavanja[];
}

/** Provera fiskalnih mesta i pravila pre čuvanja (četiri oka su posao e-mosta). */
export function proveriPodesavanje(
  mesta: FiskalnoMesto[],
  pravila: Pravilo[],
  resenjePU: ResenjePU | undefined,
): RezultatProvere {
  const greske: ProblemPodesavanja[] = [];
  const upozorenja: ProblemPodesavanja[] = [];
  const ids = new Set<string>();
  for (const m of mesta) {
    if (ids.has(m.id)) greske.push({ kod: 'dupli_id_mesta', detalj: `Fiskalno mesto ${m.id} je upisano dva puta.`, mestoId: m.id });
    ids.add(m.id);
    if (m.sistem === 'emost' && m.pfr === 'l-pfr') {
      greske.push({ kod: 'lpfr_uskoro', detalj: `„${m.naziv}“: L-PFR još nije podržan.`, mestoId: m.id });
    }
    if (jeZakljucano(m, resenjePU)) {
      upozorenja.push({ kod: 'mesto_zakljucano', detalj: `„${m.naziv}“ je u produkciji, a rešenje PU nije upisano: ne izdaje račune.`, mestoId: m.id });
    }
  }
  const redni = new Set<number>();
  for (const p of pravila) {
    if (redni.has(p.redniBroj)) greske.push({ kod: 'dupli_redni_broj', detalj: `Pravilo ${p.redniBroj} postoji dva puta.`, redniBroj: p.redniBroj });
    redni.add(p.redniBroj);
    if (p.cilj !== ZA_PREGLED && !ids.has(p.cilj)) {
      greske.push({ kod: 'nepoznato_mesto', detalj: `Pravilo ${p.redniBroj} pokazuje na nepostojeće fiskalno mesto.`, redniBroj: p.redniBroj });
    }
  }
  const poslednje = [...pravila].sort((a, b) => a.redniBroj - b.redniBroj).at(-1);
  if (!poslednje || !jeSveOstalo(poslednje)) {
    greske.push({ kod: 'nema_sve_ostalo', detalj: 'Poslednje pravilo mora biti „Sve ostalo“.' });
  } else if (poslednje.cilj !== ZA_PREGLED) {
    greske.push({ kod: 'sve_ostalo_nije_za_pregled', detalj: '„Sve ostalo“ mora ići u Za pregled.', redniBroj: poslednje.redniBroj });
  }
  return { ispravno: greske.length === 0, greske, upozorenja };
}

/** Isto kao proveriPodesavanje, ali baca grešku ako nije ispravno. */
export function zahtevajIspravnoPodesavanje(mesta: FiskalnoMesto[], pravila: Pravilo[], resenjePU?: ResenjePU): void {
  const r = proveriPodesavanje(mesta, pravila, resenjePU);
  if (!r.ispravno) {
    throw new FiskalnaGreska('NEISPRAVNO_PODESAVANJE', r.greske.map((g) => g.detalj).join(' '), { greske: r.greske });
  }
}
