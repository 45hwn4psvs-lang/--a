import { jeZakljucano, type FiskalnoMesto, type ResenjePU } from '../domen/fiskalno-mesto.js';
import { ZA_PREGLED, type Pravilo } from '../domen/pravilo.js';
import type { Kanal, RazlogZaPregled, Stampa, VrstaRacuna } from '../domen/tipovi.js';

export interface UlazRutiranja {
  prodavnica: string;
  kanal: Kanal;
  lokacija?: string;
  vrstaRacuna: VrstaRacuna;
  vremeOdluke: Date;
}

/** Ako porudžbina već ima avansni lanac, njegovo mesto uvek pobeđuje. */
export interface LanacZaRutiranje {
  fiskalnoMestoId: string;
}

export type RezultatRutiranja =
  | { ok: true; mesto: FiskalnoMesto; stampa: Stampa; pravilo?: number }
  | { ok: false; razlog: RazlogZaPregled };

function odgovara(p: Pravilo, u: UlazRutiranja): boolean {
  if (p.vaziOd.getTime() > u.vremeOdluke.getTime()) return false;
  if (p.prodavnica && p.prodavnica !== u.prodavnica) return false;
  if (p.kanal && p.kanal !== u.kanal) return false;
  if (p.lokacija && p.lokacija !== u.lokacija) return false;
  if (p.vrstaRacuna && p.vrstaRacuna !== u.vrstaRacuna) return false;
  return true;
}

/**
 * Bira fiskalno mesto: odozgo nadole (po rednom broju), prvo pravilo koje odgovara i već važi.
 * Prazno polje u pravilu = bilo koje. Avans i konačni iste porudžbine uvek na istom mestu.
 */
export function izaberiFiskalnoMesto(
  ulaz: UlazRutiranja,
  pravila: Pravilo[],
  mesta: FiskalnoMesto[],
  resenjePU: ResenjePU | undefined,
  lanac?: LanacZaRutiranje,
): RezultatRutiranja {
  const poId = new Map(mesta.map((m) => [m.id, m]));
  const proveriMesto = (mesto: FiskalnoMesto, stampa: Stampa, redni?: number): RezultatRutiranja => {
    if (jeZakljucano(mesto, resenjePU)) {
      return { ok: false, razlog: { kod: 'mesto_zakljucano', detalj: `„${mesto.naziv}“ je u produkciji bez rešenja PU.` } };
    }
    return redni === undefined ? { ok: true, mesto, stampa } : { ok: true, mesto, stampa, pravilo: redni };
  };

  const sortirana = [...pravila].sort((a, b) => a.redniBroj - b.redniBroj);
  const prvo = sortirana.find((p) => odgovara(p, ulaz));

  if (lanac) {
    const mesto = poId.get(lanac.fiskalnoMestoId);
    if (!mesto) {
      return { ok: false, razlog: { kod: 'nema_pravila', detalj: 'Fiskalno mesto avansnog lanca više ne postoji.' } };
    }
    // Štampa po pravilu koje bi inače važilo; ako ga nema, A4.
    const stampa = prvo && prvo.cilj !== ZA_PREGLED ? prvo.stampa : 'a4';
    return proveriMesto(mesto, stampa);
  }

  if (!prvo || prvo.cilj === ZA_PREGLED) {
    return { ok: false, razlog: { kod: 'nema_pravila', detalj: 'Nijedno pravilo ne određuje fiskalno mesto za ovu prodaju.' } };
  }
  const mesto = poId.get(prvo.cilj);
  if (!mesto) {
    return { ok: false, razlog: { kod: 'nema_pravila', detalj: `Pravilo ${prvo.redniBroj} pokazuje na nepostojeće mesto.` } };
  }
  return proveriMesto(mesto, prvo.stampa, prvo.redniBroj);
}
