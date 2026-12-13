import { FiskalnaGreska } from '../domen/greske.js';
import type { IshodPoziva, IshodProvere, PfrConnector, StatusPFR } from './pfr-connector.js';

/** L-PFR (uređaj u radnji, fiskalna kutija). TODO(e-most): agent i PIN, faza 3. */
export class LpfrConnector implements PfrConnector {
  readonly vrsta = 'l-pfr' as const;

  private uskoro(): never {
    throw new FiskalnaGreska('LPFR_USKORO', 'L-PFR još nije podržan.');
  }

  async status(): Promise<StatusPFR> {
    return this.uskoro();
  }
  async attention(): Promise<boolean> {
    return this.uskoro();
  }
  async pin(_pin: string): Promise<string> {
    return this.uskoro();
  }
  async createInvoice(): Promise<IshodPoziva> {
    return this.uskoro();
  }
  async getInvoice(): Promise<IshodProvere> {
    return this.uskoro();
  }
}
