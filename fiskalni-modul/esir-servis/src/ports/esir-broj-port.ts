import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';

const PUTANJA_IZDAVANJA = '/api/v3/invoices';

/**
 * ESIR broj (R-056: IB rešenja + „/“ + verzija) na zahtevu za potpis računa, u polju `invoiceNumber`.
 * Jezgro ovo polje još ne šalje. TODO(jezgro): premestiti u `pfr/taxcore-polja.ts`.
 * Bez ESIR broja produkcijski račun ne izlazi (ništa nije poslato, pa ostaje na čekanju); sandbox prolazi bez njega.
 */
export class EsirBrojPort implements HttpPort {
  constructor(
    private readonly unutra: HttpPort,
    private readonly esirBroj: string | undefined,
    private readonly okruzenje: OkruzenjeMesta,
  ) {}

  async posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    if (z.metod !== 'POST' || new URL(z.url).pathname !== PUTANJA_IZDAVANJA) return this.unutra.posalji(z);
    if (this.esirBroj === undefined) {
      if (this.okruzenje === 'production') throw new HttpGreska('pre_slanja', 'mreza', 'ESIR broj nije podešen (ESIR_IB, ESIR_VERZIJA)');
      return this.unutra.posalji(z);
    }
    const telo = JSON.parse(z.telo ?? '{}') as Record<string, unknown>;
    return this.unutra.posalji({ ...z, telo: JSON.stringify({ ...telo, invoiceNumber: this.esirBroj }) });
  }
}
