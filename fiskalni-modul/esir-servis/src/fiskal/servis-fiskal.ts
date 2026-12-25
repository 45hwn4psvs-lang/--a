import { FiscalService, FiskalnaGreska, type Kupac, type ZapisRacuna } from '@e-most/fiskalno-jezgro';

export interface RefundacijaPredracuna {
  kljuc: string;
  kupac: Kupac;
  kasir?: string;
}

/**
 * Dopuna jezgra bez izmene jezgra. Predračun Refundacija (R-051: obavezno upućuje na Predračun Prodaju) nema javnu
 * metodu u `FiscalService`, pa se ovde sastavlja od originala i ide istim tokom (`obradi`) kao i ostali dokumenti.
 * Samo cela refundacija. TODO(jezgro): premestiti uz `refundiraj`.
 */
export class ServisFiskal extends FiscalService {
  async refundirajPredracun(pfrBroj: string, r: RefundacijaPredracuna): Promise<ZapisRacuna> {
    const original = await this.original(pfrBroj, ['Proforma']);
    if (original.transakcija !== 'Sale' || !original.zahtev) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Refundira se samo predračun prodaje.', { pfrBroj });
    }
    const referenca = { pfrBroj: original.rezultat.pfrBroj, vreme: original.rezultat.sdcDateTime };
    const kasir = r.kasir ?? original.kasir;
    const { posTime: _vreme, ...osnova } = original.pripremljen;
    const { posTime: _vremeZahteva, ...zahtev } = original.zahtev;
    return this.obradi(
      { ...zahtev, kljucIdempotentnosti: r.kljuc, kupac: r.kupac, kasir },
      {
        vrsta: 'Proforma',
        transakcija: 'Refund',
        pripremljen: { ...osnova, transakcija: 'Refund', referenca, kupac: r.kupac, kasir },
        referenca,
        originalId: original.id,
        ...(original.fiskalnoMestoId !== undefined ? { mestoId: original.fiskalnoMestoId } : {}),
        ...(original.stampa !== undefined ? { stampa: original.stampa } : {}),
      },
      { radnja: 'refundacija_predracuna', pfrBroj, kupac: r.kupac, kasir: r.kasir },
    );
  }
}
