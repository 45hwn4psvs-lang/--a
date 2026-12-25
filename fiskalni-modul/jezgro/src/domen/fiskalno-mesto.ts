export interface Firma {
  pib: string;
  naziv: string;
}

/** Rešenje PU o odobrenju ESIR-a; bez njega e-most mesto ne sme u produkciju. */
export interface ResenjePU {
  broj: string;
  ibEsir: string;
  verzija: string;
}

interface Zajednicko {
  id: string;
  /** Tenant; ako je zadat, servis koristi mesto samo za tu organizaciju. */
  organizationId?: string;
  naziv: string;
  firma: Firma;
}

export interface EmostMesto extends Zajednicko {
  sistem: 'emost';
  poslovniProstor: string;
  uredjaj: string;
  pfr: 'v-pfr' | 'l-pfr';
  okruzenje: 'proba' | 'produkcija';
  /** Ključ u SecretStore; nikad bajtovi sertifikata ni lozinka. */
  sertifikatRef: string;
  vpfrUrl: string;
  jid?: string;
  sertifikatVaziDo?: Date;
}

export interface MinimaxMesto extends Zajednicko {
  sistem: 'minimax';
  nalog: string;
  organizacija: string;
  blagajna: string;
}

export type FiskalnoMesto = EmostMesto | MinimaxMesto;

/** e-most mesto u produkciji je zaključano dok nema rešenja PU. */
export function jeZakljucano(mesto: FiskalnoMesto, resenje: ResenjePU | undefined): boolean {
  return mesto.sistem === 'emost' && mesto.okruzenje === 'produkcija' && !resenje;
}
