import { Inject, Injectable } from '@nestjs/common';
import {
  LpfrConnector,
  TaxCoreProvider,
  VpfrConnector,
  VrstaPlacanja,
  ZA_PREGLED,
  type Clock,
  type EmostMesto,
  type FiscalProvider,
  type HttpPort,
  type Logger,
  type Podesavanje,
  type PosaoObilaska,
  type Pravilo,
  type SecretStore,
  type TabelaPimUPU,
  type Tabele,
} from '@e-most/fiskalno-jezgro';
import { CLOCK, CONFIG, DB, HTTP_PORT, LOGGER, SECRET_STORE, URL_IZ_SERTIFIKATA } from '../app/tokens.js';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { CuvarPfrPort } from '../ports/cuvar-pfr-port.js';
import { EsirBrojPort } from '../ports/esir-broj-port.js';
import type { UrlIzSertifikata } from '../ports/pfx-sertifikat.js';
import { PgOutbox } from '../ports/pg-outbox.js';
import { PgSkladiste } from '../ports/pg-skladiste.js';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';
import type { PosaoNaAdresi } from '../worker/uporedo.js';
import { ServisFiskal } from './servis-fiskal.js';

export interface ProdajnoMesto {
  mesto: EmostMesto;
  okruzenje: OkruzenjeMesta;
  pim: TabelaPimUPU;
}

/** Načini plaćanja iz API-ja → vrsta plaćanja na računu (TaxCore paymentType). Isto za sve tenante. */
export const NACINI_PLACANJA: Record<string, VrstaPlacanja> = {
  other: VrstaPlacanja.Other,
  cash: VrstaPlacanja.Cash,
  card: VrstaPlacanja.Card,
  check: VrstaPlacanja.Check,
  wire_transfer: VrstaPlacanja.WireTransfer,
  voucher: VrstaPlacanja.Voucher,
  mobile_money: VrstaPlacanja.MobileMoney,
};

/**
 * Poreske oznake su po prodajnom mestu (sandbox i produkcija imaju različite oznake i stope), pa se tabela
 * PIM → oznaka menja po mestu pre sastavljanja računa. Sve ostalo prepušta jezgru.
 */
class ProviderPoMestu implements FiscalProvider {
  readonly sistem = 'emost' as const;

  constructor(
    private readonly unutra: TaxCoreProvider,
    private readonly pimZa: (mestoId: string) => TabelaPimUPU | undefined,
  ) {}

  pripremi(...[zahtev, mesto, tabele, opcije]: Parameters<FiscalProvider['pripremi']>): ReturnType<FiscalProvider['pripremi']> {
    return this.unutra.pripremi(zahtev, mesto, { ...tabele, pim: this.pimZa(mesto.id) ?? {} }, opcije);
  }
  izdaj(...[mesto, racun, requestId]: Parameters<FiscalProvider['izdaj']>): ReturnType<FiscalProvider['izdaj']> {
    // R-047: opciono polje kupca samo na Promet Prodaji. Jezgro ga prenosi na kopiju, pa se ovde izostavlja.
    if (racun.vrsta === 'Copy' && racun.kupac) return this.unutra.izdaj(mesto, { ...racun, kupac: { buyerId: racun.kupac.buyerId } }, requestId);
    return this.unutra.izdaj(mesto, racun, requestId);
  }
  proveri(...a: Parameters<FiscalProvider['proveri']>): ReturnType<FiscalProvider['proveri']> {
    return this.unutra.proveri(...a);
  }
  proveriVezu(...a: Parameters<FiscalProvider['proveriVezu']>): ReturnType<FiscalProvider['proveriVezu']> {
    return this.unutra.proveriVezu(...a);
  }
  identitet(...a: Parameters<NonNullable<FiscalProvider['identitet']>>): ReturnType<NonNullable<FiscalProvider['identitet']>> {
    return this.unutra.identitet(...a);
  }
  zaIdentitet(...a: Parameters<NonNullable<FiscalProvider['zaIdentitet']>>): ReturnType<NonNullable<FiscalProvider['zaIdentitet']>> {
    return this.unutra.zaIdentitet(...a);
  }
}

interface RedMesta {
  id: string;
  code: string;
  name: string;
  environment: OkruzenjeMesta;
  pfr_kind: 'v-pfr' | 'l-pfr';
  pfr_url: string;
  secret_ref: string;
  jid: string | null;
  certificate_valid_until: Date | null;
  tax_map: Record<string, string>;
  premises_code: string;
  pib: string;
  taxpayer_name: string;
  stope: unknown;
}

const EPOHA = new Date(0);

const adresaPfr = (url: string | undefined): string => {
  try {
    return url ? new URL(url).host : '';
  } catch {
    return url ?? '';
  }
};

/** Najduže trajanje jednog slanja: čuvar pre POST-a može da pozove `status`, svaki sa rokom konektora, plus rezerva. */
export const rokSlanjaMs = (pfrTimeoutMs: number): number => 2 * pfrTimeoutMs + 10_000;

/** Jezgro, povezano sa bazom i PFR-om, za jednu organizaciju. Pravi se po zahtevu (ili po obilasku workera). */
export class OrgFiscal {
  readonly skladiste: PgSkladiste;
  readonly outbox: PgOutbox;
  readonly service: ServisFiskal;
  private ucitano: Promise<ProdajnoMesto[]> | undefined;
  /** PIM tabela po mestu; puni se pri učitavanju mesta, a to se uvek dešava pre sastavljanja računa (podesavanje()). */
  private readonly pimKes = new Map<string, TabelaPimUPU>();
  /** Mesto čije oznake stopa imenuju redove avansa (naziv „Аванс“, oznaku dopisuje PFR). */
  private mestoAvansa: string | undefined;

  constructor(
    private readonly db: Db,
    readonly organizationId: string,
    private readonly okruzenje: OkruzenjeMesta,
    http: HttpPort,
    tajne: SecretStore,
    sat: Clock,
    log: Logger,
    private readonly cfg: Config,
    urlIzSertifikata: UrlIzSertifikata,
    potvrdjeni: Set<string>,
    uporedo?: (poslovi: PosaoNaAdresi[]) => Promise<void>,
  ) {
    this.skladiste = new PgSkladiste(db, organizationId, okruzenje);
    this.outbox = new PgOutbox(db, organizationId, okruzenje);
    const taxCore = new TaxCoreProvider({
      skladiste: this.skladiste,
      http,
      tajne,
      log,
      sat,
      konektor: (mesto) =>
        mesto.pfr === 'l-pfr'
          ? new LpfrConnector()
          : new VpfrConnector({
              mesto,
              // PAC i sertifikat izlaze samo na dozvoljen host, a račun tek posle provere uid = JID.
              http: new CuvarPfrPort(
                new EsirBrojPort(http, cfg.esirBroj, mesto.okruzenje === 'proba' ? 'sandbox' : 'production'),
                { okruzenje: mesto.okruzenje === 'proba' ? 'sandbox' : 'production', jid: mesto.jid },
                urlIzSertifikata,
                potvrdjeni,
              ),
              tajne,
              log,
              sad: () => sat.sad(),
              timeoutMs: cfg.pfrTimeoutMs,
              ...(cfg.esirBroj ? { esirBroj: cfg.esirBroj } : {}),
            }),
    });
    this.service = new ServisFiskal({
      organizationId,
      // Isti period kao workerov razmak provera (ADR (d)).
      mirovanjeMs: cfg.reconcileQuietMs,
      rokSlanjaMs: rokSlanjaMs(cfg.pfrTimeoutMs),
      skladiste: this.skladiste,
      outbox: this.outbox,
      sat,
      log,
      podesavanje: () => this.podesavanje(),
      emost: new ProviderPoMestu(taxCore, (id) => this.pimKes.get(id)),
      ...(cfg.esirBroj ? { esirBroj: cfg.esirBroj } : {}),
      magacin: () => 'emost',
      ...(uporedo
        ? {
            uporedo: async (poslovi: PosaoObilaska[]) => {
              const mesta = await this.mesta();
              const adrese = new Map(mesta.map((m) => [m.mesto.id, adresaPfr(m.mesto.vpfrUrl)]));
              await uporedo(poslovi.map((p) => ({ adresa: adrese.get(p.mestoId ?? '') ?? '', posao: p.posao })));
            },
          }
        : {}),
    });
  }

  zaAvans(mestoId: string): void {
    this.mestoAvansa = mestoId;
  }

  /** Prodajna mesta organizacije u ovom okruženju. */
  mesta(): Promise<ProdajnoMesto[]> {
    this.ucitano ??= this.ucitajMesta();
    return this.ucitano;
  }

  private async ucitajMesta(): Promise<ProdajnoMesto[]> {
    const r = await this.db.uOrganizaciji(this.organizationId, (tx) =>
      tx.query<RedMesta>(
        `SELECT sp.id, sp.code, sp.name, sp.environment, sp.pfr_kind, sp.pfr_url, sp.secret_ref, sp.jid,
                sp.certificate_valid_until, sp.tax_map, p.code AS premises_code, t.pib, t.name AS taxpayer_name, s.payload AS stope
           FROM sales_points sp
           LEFT JOIN tax_rate_snapshots s ON s.organization_id = sp.organization_id AND s.fiscal_place_id = sp.id::text
           JOIN premises p ON p.organization_id = sp.organization_id AND p.id = sp.premises_id
           JOIN taxpayers t ON t.organization_id = p.organization_id AND t.id = p.taxpayer_id
          WHERE sp.environment = $1
          ORDER BY sp.created_at, sp.id`,
        [this.okruzenje],
      ),
    );
    const mesta = r.rows.map((x): ProdajnoMesto => {
      const mesto: EmostMesto = {
        id: x.id,
        organizationId: this.organizationId,
        naziv: x.name,
        firma: { pib: x.pib, naziv: x.taxpayer_name },
        sistem: 'emost',
        poslovniProstor: x.premises_code,
        uredjaj: x.code,
        pfr: x.pfr_kind,
        okruzenje: x.environment === 'sandbox' ? 'proba' : 'produkcija',
        sertifikatRef: x.secret_ref,
        vpfrUrl: x.pfr_url,
      };
      if (x.jid) mesto.jid = x.jid;
      if (x.certificate_valid_until) mesto.sertifikatVaziDo = x.certificate_valid_until;
      if (x.stope) this.skladiste.unesiStope(x.id, x.stope);
      return { mesto, okruzenje: x.environment, pim: x.tax_map as TabelaPimUPU };
    });
    for (const m of mesta) this.pimKes.set(m.mesto.id, m.pim);
    return mesta;
  }

  private async podesavanje(): Promise<Podesavanje> {
    const mesta = await this.mesta();
    // Pravilo po prodajnom mestu (prodavnica = id mesta), a sve ostalo ide u Za pregled (jezgro to traži).
    const pravila: Pravilo[] = mesta.map((m, i) => ({
      redniBroj: i + 1,
      prodavnica: m.mesto.id,
      cilj: m.mesto.id,
      stampa: 'a4',
      vaziOd: EPOHA,
    }));
    pravila.push({ redniBroj: 100_000, cilj: ZA_PREGLED, stampa: 'a4', vaziOd: EPOHA });
    const pim = this.mestoAvansa !== undefined ? (this.pimKes.get(this.mestoAvansa) ?? {}) : {};
    const tabele: Tabele = { pim: pim as TabelaPimUPU, placanja: NACINI_PLACANJA, rezim: 'standardni' };
    const p: Podesavanje = { mesta: mesta.map((m) => m.mesto), pravila, tabele };
    if (this.cfg.resenjePU) p.resenjePU = this.cfg.resenjePU;
    return p;
  }
}

@Injectable()
export class FiscalFactory {
  private readonly potvrdjeni = new Set<string>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(HTTP_PORT) private readonly http: HttpPort,
    @Inject(SECRET_STORE) private readonly tajne: SecretStore,
    @Inject(CLOCK) private readonly sat: Clock,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(URL_IZ_SERTIFIKATA) private readonly urlIzSertifikata: UrlIzSertifikata,
  ) {}

  /** Uvek jedno okruženje: liste, ključevi prodaje i lanci sandbox-a i produkcije se ne mešaju. */
  forOrg(organizationId: string, okruzenje: OkruzenjeMesta, uporedo?: (poslovi: PosaoNaAdresi[]) => Promise<void>): OrgFiscal {
    return new OrgFiscal(this.db, organizationId, okruzenje, this.http, this.tajne, this.sat, this.log, this.cfg, this.urlIzSertifikata, this.potvrdjeni, uporedo);
  }
}
