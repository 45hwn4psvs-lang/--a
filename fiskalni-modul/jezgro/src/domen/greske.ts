/** Stabilni kodovi grešaka jezgra. Testovi i e-most proveravaju `kod`, ne tekst. */
export type KodGreske =
  | 'NEISPRAVAN_IZNOS'
  | 'PREKORACENJE'
  | 'NEISPRAVNA_KOLICINA'
  | 'NEISPRAVNO_PODESAVANJE'
  | 'KLJUC_DRUGO_TELO'
  | 'REFUNDACIJA_BEZ_KUPCA'
  | 'BEZ_REFERENCE'
  | 'KOLICINA_PREKO_ORIGINALA'
  | 'AVANS_ZATVOREN'
  | 'AVANS_CEO_UPLACEN'
  | 'ZBIR_NULA'
  | 'SPECIFIKACIJA_NE_ODGOVARA'
  | 'LPFR_USKORO'
  | 'IZDAO_MINIMAX'
  | 'NEDOZVOLJEN_PRELAZ'
  | 'NEPOZNAT_RACUN'
  | 'NEPOZNAT_LANAC'
  | 'NEPOZNATO_MESTO'
  | 'STORNO_BEZ_RAZLOGA'
  | 'UVEZEN_LANAC_IMA_RACUNE'
  | 'NEISPRAVAN_KUPAC'
  | 'NEISPRAVAN_ODGOVOR'
  | 'U_OBRADI'
  | 'KONFLIKT_VERZIJE'
  | 'NEPROMENLJIV_ZAPIS'
  | 'NEDOZVOLJENA_RADNJA'
  | 'PLACANJE_NEJASNO'
  /** Trajno: prodaju (porudžbinu) već drži dokument drugog sadržaja, ili je refundirana a novi račun nije izričito tražen. */
  | 'PRODAJA_ZAUZETA'
  /** Prolazno: raniji dokument iste prodaje još nije proveren kod PU; ponoviti kasnije. */
  | 'PRODAJA_NA_PROVERI'
  /** Raniji dokument iste prodaje ne može da se proveri bez odluke operatera: ponavljanje ne pomaže. */
  | 'PRODAJA_BLOKIRANA'
  /** Brava skladišta je izgubljena dok je posao trajao (npr. prekinuta veza sa bazom). */
  | 'BRAVA_IZGUBLJENA'
  /** Za istu prodaju kod PU postoji još jedan račun; prvo se ispravlja (stornira) duplikat. */
  | 'POSTOJI_DUPLIKAT';

export class FiskalnaGreska extends Error {
  readonly kod: KodGreske;
  readonly detalji: Readonly<Record<string, unknown>> | undefined;

  constructor(kod: KodGreske, poruka: string, detalji?: Record<string, unknown>) {
    super(`${kod}: ${poruka}`);
    this.name = 'FiskalnaGreska';
    this.kod = kod;
    this.detalji = detalji;
  }
}

export function jeFiskalnaGreska(e: unknown, kod?: KodGreske): e is FiskalnaGreska {
  return e instanceof FiskalnaGreska && (kod === undefined || e.kod === kod);
}
