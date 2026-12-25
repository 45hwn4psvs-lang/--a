import { Inject, Injectable } from '@nestjs/common';
import { jeFiskalnaGreska, type Clock, type Logger, type ZapisRacuna } from '@e-most/fiskalno-jezgro';
import { CLOCK, CONFIG, DB, LOGGER } from '../app/tokens.js';
import type { Config } from '../config.js';
import { jeUuid, type Db } from '../db/db.js';
import { FiscalFactory, type OrgFiscal } from '../fiskal/fiscal-factory.js';
import { MESTA_ZA_KLJUC, type Autentifikacija } from '../tenancy/api-keys.js';
import { ApiProblem } from './errors.js';
import { IdempotencyService, type Ishod, type Plan } from './idempotency.service.js';
import { kupacJezgra } from './kupac.js';
import { placanjaRefundacijeIzTela, prikaziRacun, statusIzStanja, stavkeRefundacijeIzTela, zahtevJezgra } from './mapiranje.js';
import type {
  KopijaApi,
  OdbaciApi,
  PrihvatiApi,
  ProdajaApi,
  RacunApi,
  RacunSaKopijomApi,
  RefundacijaApi,
  RefundacijaPredracunaApi,
  StornoApi,
  ZahtevZaRacunApi,
} from './schemas.js';

export type Odluka = ({ tip: 'accept' } & PrihvatiApi) | ({ tip: 'reject' } & OdbaciApi);

/** Izdavanje i čitanje računa kroz jezgro. Idempotentnost: `IdempotencyService`. */
@Injectable()
export class ReceiptsService {
  constructor(
    @Inject(FiscalFactory) private readonly factory: FiscalFactory,
    @Inject(IdempotencyService) private readonly idempotencija: IdempotencyService,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(CLOCK) private readonly sat: Clock,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(DB) private readonly db: Db,
  ) {}

  fiscal(auth: Autentifikacija): OrgFiscal {
    return this.factory.forOrg(auth.organizationId, MESTA_ZA_KLJUC[auth.okruzenje]);
  }

  kljucJezgra(auth: Autentifikacija, idemKljuc: string): string {
    return `${auth.organizationId}:${idemKljuc}`;
  }

  /** R-056: produkcijski dokument bez ESIR broja ne sme da nastane. */
  zahtevajEsirBroj(auth: Autentifikacija): void {
    if (auth.okruzenje === 'live' && !this.cfg.esirBroj) {
      throw new ApiProblem(422, 'esir_number_not_configured', 'ESIR broj nije podešen (ESIR_IB, ESIR_VERZIJA); live_ ključ ne izdaje račune.');
    }
  }

  async kreiraj(auth: Autentifikacija, idemKljuc: string, telo: ZahtevZaRacunApi): Promise<Ishod<RacunSaKopijomApi>> {
    const fiscal = this.fiscal(auth);
    const kljuc = this.kljucJezgra(auth, idemKljuc);
    let plan: Plan<RacunSaKopijomApi>;
    switch (telo.type) {
      case 'copy':
        plan = await this.planKopije(fiscal, auth, kljuc, telo);
        break;
      case 'refund':
      case 'training_refund':
        plan = await this.planRefundacije(fiscal, auth, kljuc, telo);
        break;
      case 'proforma_refund':
        plan = await this.planRefundacijePredracuna(fiscal, auth, kljuc, telo);
        break;
      default:
        plan = await this.planProdaje(fiscal, auth, kljuc, idemKljuc, telo);
    }
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { telo }, plan);
  }

  async kopija(auth: Autentifikacija, idemKljuc: string, id: string): Promise<Ishod<RacunSaKopijomApi>> {
    const fiscal = this.fiscal(auth);
    const original = await this.nadji(fiscal, id);
    const kljuc = this.kljucJezgra(auth, idemKljuc);
    if (original.vrsta === 'Copy') {
      throw new ApiProblem(409, 'action_not_allowed', 'Kopija se ne kopira: kopirajte originalni račun ili refundaciju.');
    }
    const pfrBroj = this.izdatBroj(original);
    const plan = this.planJednog(fiscal, auth, kljuc, () => fiscal.service.kopija(pfrBroj, { kljuc }));
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: 'copy', id }, plan);
  }

  async storno(auth: Autentifikacija, idemKljuc: string, id: string, b: StornoApi): Promise<Ishod<RacunSaKopijomApi>> {
    const fiscal = this.fiscal(auth);
    const pfrBroj = this.izdatBroj(await this.nadji(fiscal, id));
    const kljuc = this.kljucJezgra(auth, idemKljuc);
    const plan = this.planJednog(fiscal, auth, kljuc, () =>
      fiscal.service.storno(pfrBroj, { kljuc, razlog: b.reason, ...(b.cashier ? { kasir: b.cashier } : {}) }),
    );
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: 'storno', id, telo: b }, plan);
  }

  /**
   * Ručna odluka operatera (`prihvati` / `odbaci` u jezgru); ko i zašto ostaje u dnevniku računa. Uz live_ traži
   * operatorski ključ (`api_keys.operator`).
   */
  async odluci(auth: Autentifikacija, idemKljuc: string, id: string, o: Odluka): Promise<Ishod<RacunSaKopijomApi>> {
    if (auth.okruzenje === 'live' && !(await this.jeOperatorski(auth))) {
      throw new ApiProblem(403, 'operator_key_required', 'Odluke operatera uz live_ okruženje traže operatorski API ključ.');
    }
    const fiscal = this.fiscal(auth);
    const z0 = await this.nadji(fiscal, id);
    // Uz ime operatera upisuje se i kojim API ključem je odluka doneta.
    const odluka = { operater: `${o.operator} [api_key ${auth.apiKeyId}]`, razlog: o.reason, nalog: auth.apiKeyId };
    const plan: Plan<RacunSaKopijomApi> = {
      kljucevi: [],
      ponovi: (zapisId) => this.ponovi(fiscal, auth, zapisId),
      izvrsi: async () => {
        const z =
          o.tip === 'accept'
            ? await fiscal.service.prihvati(z0.kljuc, {
                ...odluka,
                pfrBroj: o.invoice_number,
                ...(o.issued_at ? { saPortala: { vreme: new Date(o.issued_at) } } : {}),
              })
            : await fiscal.service.odbaci(z0.kljuc, {
                ...odluka,
                ...(o.not_at_tax_authority ? { potvrdaNePostoji: { dokaz: o.not_at_tax_authority.evidence } } : {}),
              });
        this.log.warn('api: odluka operatera', { zapis: z.id, radnja: o.tip, api_key: auth.apiKeyId });
        const odgovor = await this.prikazi(fiscal, auth, z);
        if (o.tip === 'reject' && z.odluka?.vrsta !== 'odbaceno') {
          throw new ApiProblem(409, 'action_not_allowed', 'Račun je nađen kod PU i ne može se odbaciti.', { receipt: odgovor });
        }
        return { zapisId: z.id, odgovor, ponovljen: false };
      },
    };
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: o.tip, id, telo: o }, plan);
  }

  private async jeOperatorski(auth: Autentifikacija): Promise<boolean> {
    const r = await this.db.uOrganizaciji(auth.organizationId, (tx) =>
      tx.query<{ operator: boolean }>('SELECT operator FROM api_keys WHERE id = $1 AND revoked_at IS NULL', [auth.apiKeyId]),
    );
    return r.rows[0]?.operator === true;
  }

  /**
   * Zauzeta prodaja i duplikat: uz kod greške ide i račun koji smeta (javni id, status, PFR broj), a za prolazno
   * zauzeće i `Retry-After` (blokada koja čeka operatera ga nema). Interni ključevi jezgra ne izlaze iz servisa.
   */
  async saDetaljima<T>(fiscal: OrgFiscal, posao: () => Promise<T>): Promise<T> {
    try {
      return await posao();
    } catch (e) {
      const saRacunom = ['PRODAJA_ZAUZETA', 'PRODAJA_NA_PROVERI', 'PRODAJA_BLOKIRANA', 'POSTOJI_DUPLIKAT'];
      if (!jeFiskalnaGreska(e) || !saRacunom.includes(e.kod)) throw e;
      const d = (e.detalji ?? {}) as { zapisId?: string; duplikati?: { zapisId: string }[] };
      const poruka = e.message.replace(/^[A-Z_]+: /, '');
      const opisi = async (ids: string[]) => {
        const javni = await fiscal.skladiste.javniIdovi(ids);
        const svi = await Promise.all(ids.map((id) => fiscal.skladiste.procitaj(id)));
        return svi.flatMap((z) => (z && javni.has(z.id) ? [{ receipt_id: javni.get(z.id), status: statusIzStanja(z.stanje), invoice_number: z.rezultat?.pfrBroj ?? null }] : []));
      };
      if (e.kod === 'POSTOJI_DUPLIKAT') {
        throw new ApiProblem(409, 'duplicate_exists', poruka, { duplicates: await opisi((d.duplikati ?? []).map((x) => x.zapisId)) });
      }
      const [nosilac] = d.zapisId ? await opisi([d.zapisId]) : [];
      if (e.kod === 'PRODAJA_ZAUZETA') throw new ApiProblem(409, 'sale_already_recorded', poruka, nosilac ? { receipt: nosilac } : undefined);
      if (e.kod === 'PRODAJA_BLOKIRANA') throw new ApiProblem(409, 'sale_blocked_needs_operator', poruka, nosilac ? { receipt: nosilac } : undefined);
      throw new ApiProblem(409, 'sale_pending_check', poruka, nosilac ? { receipt: nosilac } : undefined, {
        'Retry-After': String(Math.ceil(this.cfg.reconcileQuietMs / 1000)),
      });
    }
  }

  async procitaj(auth: Autentifikacija, id: string): Promise<RacunSaKopijomApi> {
    const fiscal = this.fiscal(auth);
    return this.prikazi(fiscal, auth, await this.nadji(fiscal, id));
  }

  /** Odustajanje od dokumenta koji sigurno ne postoji kod PU; pravila su u jezgru (`otkazi`). */
  async otkazi(auth: Autentifikacija, id: string): Promise<RacunSaKopijomApi> {
    const fiscal = this.fiscal(auth);
    const z = await fiscal.service.otkazi((await this.nadji(fiscal, id)).kljuc);
    const racun = await this.prikazi(fiscal, auth, z);
    if (z.stanje !== 'OTKAZAN') {
      throw new ApiProblem(409, 'action_not_allowed', 'Račun je nađen kod PU i ne može se otkazati.', { receipt: racun });
    }
    return racun;
  }

  private async nadji(fiscal: OrgFiscal, id: string): Promise<ZapisRacuna> {
    if (!jeUuid(id)) throw new ApiProblem(404, 'receipt_not_found', 'Račun nije pronađen.');
    const interni = await fiscal.skladiste.idZaJavni(id);
    const z = interni ? await fiscal.skladiste.procitaj(interni) : undefined;
    if (!z || !(await this.uOkruzenju(fiscal, z))) throw new ApiProblem(404, 'receipt_not_found', 'Račun nije pronađen.');
    return z;
  }

  private izdatBroj(z: ZapisRacuna): string {
    if (!z.rezultat) throw new ApiProblem(409, 'action_not_allowed', 'Račun nije izdat.');
    return z.rezultat.pfrBroj;
  }

  // ───────── planovi: sve provere koje ne traže upis ─────────

  /** Radnja koja daje jedan zapis (refundacija uz njega i kopiju). */
  private planJednog(
    fiscal: OrgFiscal,
    auth: Autentifikacija,
    kljuc: string,
    posao: (vreme: Date) => Promise<ZapisRacuna>,
    kopijaUz?: () => ZapisRacuna | undefined,
  ): Plan<RacunSaKopijomApi> {
    return {
      kljucevi: [kljuc],
      ponovi: (zapisId) => this.ponovi(fiscal, auth, zapisId),
      izvrsi: async (vreme) => {
        this.zahtevajEsirBroj(auth);
        const z = await this.saDetaljima(fiscal, () => posao(vreme));
        // Jezgro je prodaju našlo pod drugim ključem i vratilo taj zapis: ništa novo nije izdato.
        if (z.kljuc !== kljuc) return { zapisId: z.id, odgovor: await this.prikazi(fiscal, auth, z), ponovljen: true };
        return { zapisId: z.id, odgovor: await this.sastavi(fiscal, auth, z, kopijaUz?.()), ponovljen: false };
      },
    };
  }

  private async planProdaje(fiscal: OrgFiscal, auth: Autentifikacija, kljuc: string, idemKljuc: string, b: ProdajaApi): Promise<Plan<RacunSaKopijomApi>> {
    if (b.type === 'training' && auth.okruzenje !== 'test') {
      throw new ApiProblem(422, 'training_requires_test_key', 'Račun za obuku se izdaje samo test_ ključem, na sandbox prodajnom mestu.');
    }
    await this.trebaMesto(fiscal, b.sales_point_id);
    // Bez prave porudžbine ista prodaja pod novim Idempotency-Key bila bi drugi račun.
    if (auth.okruzenje === 'live' && !b.order_ref?.trim()) {
      throw new ApiProblem(422, 'order_ref_required', 'Za live_ ključ je obavezan order_ref: ista porudžbina ne sme dobiti drugi račun.');
    }
    const zahtev = (vreme: Date) => ({
      ...zahtevJezgra(b, kljuc, b.sales_point_id, vreme, b.order_ref ?? idemKljuc, b.type === 'normal'),
      ...(b.reissue ? { ponovnoIzdavanje: true } : {}),
    });
    zahtev(this.sat.sad()); // samo provera iznosa i kupca; baca ApiProblem
    const vrsta = ({ normal: 'Normal', training: 'Training', proforma: 'Proforma' } as const)[b.type];
    return this.planJednog(fiscal, auth, kljuc, (vreme) => fiscal.service.izdaj(zahtev(vreme), { vrsta }));
  }

  async trebaMesto(fiscal: OrgFiscal, id: string): Promise<void> {
    if (!(await fiscal.mesta()).some((m) => m.mesto.id === id)) {
      throw new ApiProblem(404, 'sales_point_not_found', 'Prodajno mesto ne postoji za ovaj ključ (test_ ključ vidi samo sandbox, live_ samo produkciju).');
    }
  }

  private async planKopije(fiscal: OrgFiscal, auth: Autentifikacija, kljuc: string, b: KopijaApi): Promise<Plan<RacunSaKopijomApi>> {
    await this.trebaOriginal(fiscal, b.reference.original_invoice_number);
    return this.planJednog(fiscal, auth, kljuc, () => fiscal.service.kopija(b.reference.original_invoice_number, { kljuc }));
  }

  private async planRefundacije(fiscal: OrgFiscal, auth: Autentifikacija, kljuc: string, b: RefundacijaApi): Promise<Plan<RacunSaKopijomApi>> {
    const original = await this.trebaOriginal(fiscal, b.reference.original_invoice_number);
    if (b.type === 'training_refund') {
      if (auth.okruzenje !== 'test') throw new ApiProblem(422, 'training_requires_test_key', 'Refundacija obuke se izdaje samo test_ ključem.');
      if (original.vrsta !== 'Training') throw new ApiProblem(409, 'action_not_allowed', 'training_refund se poziva na račun za obuku.');
    }
    const kupac = kupacJezgra(b.buyer, { dozvoljenoPolje: false });
    const stavke = stavkeRefundacijeIzTela(b);
    const placanja = placanjaRefundacijeIzTela(b);
    let kopija: ZapisRacuna | undefined;
    return this.planJednog(
      fiscal,
      auth,
      kljuc,
      async () => {
        const [glavni, k] = await fiscal.service.refundiraj(b.reference.original_invoice_number, {
          kljuc,
          kupac,
          ...(stavke ? { stavke } : {}),
          ...(placanja ? { placanja } : {}),
          ...(b.cashier ? { kasir: b.cashier } : {}),
        });
        kopija = k;
        return glavni as ZapisRacuna;
      },
      () => kopija,
    );
  }

  private async planRefundacijePredracuna(fiscal: OrgFiscal, auth: Autentifikacija, kljuc: string, b: RefundacijaPredracunaApi): Promise<Plan<RacunSaKopijomApi>> {
    await this.trebaOriginal(fiscal, b.reference.original_invoice_number);
    const kupac = kupacJezgra(b.buyer, { dozvoljenoPolje: false });
    const o = { kljuc, kupac, ...(b.cashier ? { kasir: b.cashier } : {}) };
    return this.planJednog(fiscal, auth, kljuc, () => fiscal.service.refundirajPredracun(b.reference.original_invoice_number, o));
  }

  private async trebaOriginal(fiscal: OrgFiscal, pfrBroj: string): Promise<ZapisRacuna> {
    const original = await fiscal.skladiste.poPfrBroju(pfrBroj);
    if (!original || !(await this.uOkruzenju(fiscal, original))) {
      throw new ApiProblem(404, 'original_not_found', 'Originalni račun nije pronađen za ovaj ključ.');
    }
    return original;
  }

  /** Račun pripada okruženju ključa ako je njegovo prodajno mesto među mestima tog okruženja. */
  private async uOkruzenju(fiscal: OrgFiscal, z: ZapisRacuna): Promise<boolean> {
    return (await fiscal.mesta()).some((m) => m.mesto.id === z.prodavnica);
  }

  // ───────── prikaz ─────────

  async ponovi(fiscal: OrgFiscal, auth: Autentifikacija, zapisId: string): Promise<RacunSaKopijomApi> {
    const z = await fiscal.skladiste.procitaj(zapisId);
    if (!z) throw new ApiProblem(500, 'internal_error', 'Račun za ovaj ključ nije pronađen.');
    return this.prikazi(fiscal, auth, z);
  }

  async prikazi(fiscal: OrgFiscal, auth: Autentifikacija, z: ZapisRacuna): Promise<RacunSaKopijomApi> {
    let kopija: ZapisRacuna | undefined;
    if (z.transakcija === 'Refund' && z.vrsta !== 'Copy') kopija = await fiscal.skladiste.poKljucu(`${z.kljuc}:kopija`);
    return this.sastavi(fiscal, auth, z, kopija);
  }

  async sastavi(fiscal: OrgFiscal, auth: Autentifikacija, z: ZapisRacuna, kopija?: ZapisRacuna): Promise<RacunSaKopijomApi> {
    const okruzenje = MESTA_ZA_KLJUC[auth.okruzenje];
    const ids = [z, kopija].flatMap((x) => (x ? [x.id, ...(x.originalId ? [x.originalId] : [])] : []));
    const javni = await fiscal.skladiste.javniIdovi(ids);
    const glavni: RacunApi = prikaziRacun(z, okruzenje, javni);
    return { ...glavni, copy: kopija ? prikaziRacun(kopija, okruzenje, javni) : null };
  }
}
