import { HttpGreska, type SecretStore, type TajneMesta } from '@e-most/fiskalno-jezgro';
import { GreskaTajne } from './file-secret-store.js';
import { zapamtiTajnu } from './redakcija.js';

/**
 * Jezgro tumači svaku grešku koja nije `HttpGreska` kao NEPOZNAT ISHOD (ne zna da li je zahtev otišao). Nedostupne tajne
 * znače da zahtev sigurno NIJE otišao, pa se prijavljuju kao greška pre slanja: račun ostaje NOT_FISCALIZED i worker ga
 * ponavlja kad se tajne isprave, umesto da završi na proveri kod PU.
 */
export class TajneZaPfr implements SecretStore {
  constructor(private readonly unutra: SecretStore) {}

  async procitaj(ref: string): Promise<TajneMesta> {
    try {
      const t = await this.unutra.procitaj(ref);
      // Od ovog trenutka se vrednosti uklanjaju iz svakog log reda i poruke greške.
      zapamtiTajnu(t.pak);
      zapamtiTajnu(t.lozinka);
      return t;
    } catch (e) {
      throw new HttpGreska('pre_slanja', 'mreza', e instanceof GreskaTajne ? e.message : 'tajne nisu dostupne');
    }
  }
}
