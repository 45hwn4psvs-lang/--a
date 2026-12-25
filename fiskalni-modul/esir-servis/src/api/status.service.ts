import { Inject, Injectable } from '@nestjs/common';
import { CONFIG } from '../app/tokens.js';
import type { Config } from '../config.js';
import { FiscalFactory } from '../fiskal/fiscal-factory.js';
import { MESTA_ZA_KLJUC, type Autentifikacija } from '../tenancy/api-keys.js';
import { ocistiTekst } from '../ports/redakcija.js';
import { ApiProblem } from './errors.js';

export interface StatusOdgovor {
  service: { name: string; version: string; esir_number: string | null };
  environment: 'sandbox' | 'production';
  sales_points: {
    id: string;
    name: string;
    environment: 'sandbox' | 'production';
    pfr: {
      ok: boolean;
      time: string | null;
      error: string | null;
      tax_rates: { label: string; rate_percent: string; name: string; category: string; valid_from: string }[];
    };
  }[];
}

/** Stanje veze sa PFR-om po prodajnom mestu, sa važećim poreskim oznakama i stopama (nikad zakucanim). */
@Injectable()
export class StatusService {
  constructor(
    @Inject(FiscalFactory) private readonly factory: FiscalFactory,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  async status(auth: Autentifikacija, prodajnoMestoId?: string): Promise<StatusOdgovor> {
    const okruzenje = MESTA_ZA_KLJUC[auth.okruzenje];
    const fiscal = this.factory.forOrg(auth.organizationId, [okruzenje]);
    let mesta = await fiscal.mesta();
    if (prodajnoMestoId !== undefined) {
      mesta = mesta.filter((m) => m.mesto.id === prodajnoMestoId);
      if (!mesta.length) throw new ApiProblem(404, 'sales_point_not_found', 'Prodajno mesto ne postoji za ovaj ključ.');
    }
    const mestaOdgovor = await Promise.all(
      mesta.map(async (m) => {
        const veza = await fiscal.service.proveriVezu(m.mesto.id);
        return {
          id: m.mesto.id,
          name: m.mesto.naziv,
          environment: m.okruzenje,
          pfr: {
            ok: veza.ok,
            time: veza.vremePFR ? veza.vremePFR.toISOString() : null,
            error: veza.ok ? null : ocistiTekst(veza.greska ?? 'PFR ne odgovara.'),
            tax_rates: (veza.stope?.stope ?? []).map((s) => ({
              label: s.oznaka,
              rate_percent: (s.stopa / 100).toFixed(2),
              name: s.naziv,
              category: s.kategorija,
              valid_from: s.vaziOd.toISOString(),
            })),
          },
        };
      }),
    );
    const r = this.cfg.resenjePU;
    return {
      service: { name: 'esir-servis', version: this.cfg.serviceVersion, esir_number: r ? `${r.ibEsir}/${r.verzija}` : null },
      environment: okruzenje,
      sales_points: mestaOdgovor,
    };
  }
}
