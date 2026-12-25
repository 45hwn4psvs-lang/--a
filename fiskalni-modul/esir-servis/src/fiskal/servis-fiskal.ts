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
    // Predračun se refundira samo ceo, pa i samo jednom.
    const ranija = (await this.o.skladiste.poOriginalu(original.id)).find(
      (z) => z.transakcija === 'Refund' && z.vrsta === 'Proforma' && z.stanje !== 'REJECTED' && z.stanje !== 'OTKAZAN' && z.kljuc !== r.kljuc,
    );
    if (ranija) throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Predračun je već refundiran (ili je refundacija u toku).', { pfrBroj });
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
        // I baza (provera pod bravom originala) tada odbija drugu refundaciju iz drugog procesa.
        refundiraneStavke: original.pripremljen.stavke.map((s, stavka) => ({ stavka, kolicina: s.kolicina })),
        ...(original.fiskalnoMestoId !== undefined ? { mestoId: original.fiskalnoMestoId } : {}),
        ...(original.stampa !== undefined ? { stampa: original.stampa } : {}),
      },
      { radnja: 'refundacija_predracuna', pfrBroj, kupac: r.kupac, kasir: r.kasir },
    );
  }
}
