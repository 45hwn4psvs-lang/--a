import type { PimOznaka, PoreskaOznakaPU, PoreskaStopa, PoreskeStope, RazlogZaPregled } from '../domen/tipovi.js';

/** Tabela iz podešavanja (CN 1.4): PIM oznaka → oznaka sa računa. */
export type TabelaPimUPU = Partial<Record<PimOznaka, PoreskaOznakaPU>>;

export type RezultatOznake = { ok: true; stopa: PoreskaStopa } | { ok: false; razlog: RazlogZaPregled };

const TRAZI_OSNOV: readonly PimOznaka[] = ['Z', 'E'];

/** Važeća stopa za oznaku na dan: poslednja sa vaziOd ≤ datum i bez isteka. */
export function vazecaStopa(stope: PoreskeStope, oznaka: PoreskaOznakaPU, datum: Date): PoreskaStopa | undefined {
  return stope.stope
    .filter((s) => s.oznaka === oznaka && s.vaziOd.getTime() <= datum.getTime() && (!s.vaziDo || s.vaziDo.getTime() > datum.getTime()))
    .sort((a, b) => b.vaziOd.getTime() - a.vaziOd.getTime())[0];
}

/**
 * PIM oznaka stavke → važeća poreska stopa PFR-a. Nikad podrazumevana vrednost:
 * bez oznake, bez para u tabeli ili bez važeće stope stavka ide u Za pregled.
 */
export function mapirajOznaku(
  nazivStavke: string,
  pimOznaka: PimOznaka | undefined,
  osnovOslobodjenja: string | undefined,
  tabela: TabelaPimUPU,
  stope: PoreskeStope,
  datum: Date,
): RezultatOznake {
  const razlog = (detalj: string): RezultatOznake => ({ ok: false, razlog: { kod: 'stavka_bez_stope', detalj } });
  if (!pimOznaka) return razlog(`„${nazivStavke}“ nema PDV stopu u PIM-u.`);
  if (TRAZI_OSNOV.includes(pimOznaka) && !osnovOslobodjenja?.trim()) {
    // TODO(pravno): da li PU traži osnov na samom računu ili samo u evidenciji.
    return razlog(`„${nazivStavke}“ ima oznaku ${pimOznaka}, a nema upisan osnov oslobođenja.`);
  }
  const oznaka = tabela[pimOznaka];
  if (!oznaka) return razlog(`PIM oznaka ${pimOznaka} nije povezana sa oznakom na računu.`);
  const stopa = vazecaStopa(stope, oznaka, datum);
  if (!stopa) return razlog(`Oznaka ${oznaka} ne važi u PFR-u na dan računa.`);
  return { ok: true, stopa };
}
