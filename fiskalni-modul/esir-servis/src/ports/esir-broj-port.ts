import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';

const PUTANJA_IZDAVANJA = '/api/v3/invoices';

/**
 * Bez ESIR broja (R-056) produkcijski račun ne izlazi: ništa nije poslato, pa zapis ostaje na čekanju. Sandbox prolazi
 * i bez njega. Sam broj u zahtev upisuje jezgro (`VpfrConnector`, opcija `esirBroj`).
 */
export class EsirBrojPort implements HttpPort {
  constructor(
    private readonly unutra: HttpPort,
    private readonly esirBroj: string | undefined,
    private readonly okruzenje: OkruzenjeMesta,
  ) {}

  async posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    const izdavanje = z.metod === 'POST' && new URL(z.url).pathname === PUTANJA_IZDAVANJA;
    if (izdavanje && this.esirBroj === undefined && this.okruzenje === 'production') {
      throw new HttpGreska('pre_slanja', 'mreza', 'ESIR broj nije podešen (ESIR_IB, ESIR_VERZIJA)');
    }
    return this.unutra.posalji(z);
  }
}
