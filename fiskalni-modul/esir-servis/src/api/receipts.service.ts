import { Inject, Injectable } from '@nestjs/common';
import { jeFiskalnaGreska, type Clock, type Logger, type ZapisRacuna } from '@e-most/fiskalno-jezgro';
import { CLOCK, CONFIG, DB, LOGGER } from '../app/tokens.js';
import type { Config } from '../config.js';
import { jeUuid, type Db } from '../db/db.js';
import { FiscalFactory, type OrgFiscal } from '../fiskal/fiscal-factory.js';
import { MESTA_ZA_KLJUC, type Autentifikacija } from '../tenancy/api-keys.js';
import { hesTela } from '../util/canonical-json.js';
import { ApiProblem } from './errors.js';
import { placanjaRefundacijeIzTela, prikaziRacun, stavkeRefundacijeIzTela, zahtevJezgra } from './mapiranje.js';
import type { KopijaApi, ProdajaApi, RacunApi, RacunSaKopijomApi, RefundacijaApi, ZahtevZaRacunApi } from './schemas.js';

export interface IshodKreiranja {
  racun: RacunSaKopijomApi;
  /** Odgovor na ponovljen zahtev sa istim Idempotency-Key. */
  ponovljen: boolean;
}

interface Izvrsilac {
  (vremeOdluke: Date): Promise<{ glavni: ZapisRacuna; kopija?: ZapisRacuna }>;
}

interface RedKljuca {
  body_hash: string;
  environment: 'test' | 'live' | null;
  receipt_id: string | null;
  request_time: Date | null;
  created_at: Date;
}

const spavaj = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Izdavanje i čitanje računa kroz jezgro. Idempotentnost u dva sloja:
 *  - API sloj (`idempotency_keys`, scope 'api'): isti Idempotency-Key + isto telo daje isti račun, a drugo telo 409.
 *    Prvi zahtev je vlasnik i radi posao; istovremeni zahtevi sa istim ključem čekaju njegov rezultat.
 *  - sloj jezgra (scope 'core'): `rezervisiKljuc` pre svakog poziva PFR-a, pa ni prekid usred posla ne pravi dva računa.
 * Trenutak odluke se zapisuje pri prvom prijemu, da ponovljen zahtev napravi identičan dokument za jezgro.
 */
@Injectable()
export class ReceiptsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(FiscalFactory) private readonly factory: FiscalFactory,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(CLOCK) private readonly sat: Clock,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  private fiscal(auth: Autentifikacija): OrgFiscal {
    return this.factory.forOrg(auth.organizationId, [MESTA_ZA_KLJUC[auth.okruzenje]]);
  }

  async kreiraj(auth: Autentifikacija, idemKljuc: string, telo: ZahtevZaRacunApi): Promise<IshodKreiranja> {
    const fiscal = this.fiscal(auth);
    const kljuc = `${auth.organizationId}:${idemKljuc}`;
    const hes = hesTela({ okruzenje: auth.okruzenje, telo });
    const izvrsilac = await this.pripremi(fiscal, auth, kljuc, idemKljuc, telo);

    for (let pokusaj = 0; pokusaj < 4; pokusaj++) {
      const rez = await this.rezervisi(auth, idemKljuc, hes);
      if (rez.vlasnik) return this.izvrsi(fiscal, auth, idemKljuc, kljuc, rez.vreme, izvrsilac);

      const red = rez.red;
      if (red.body_hash !== hes) {
        throw new ApiProblem(409, 'idempotency_key_reused', 'Idempotency-Key je već upotrebljen za drugi zahtev.');
      }
      if (red.receipt_id) return this.ponovi(fiscal, auth, red.receipt_id);

      const ishod = await this.pricekaj(auth, idemKljuc);
      if (ishod.tip === 'gotovo') return this.ponovi(fiscal, auth, ishod.racunId);
      if (ishod.tip === 'oslobodjen') continue; // vlasnik je odustao (npr. neispravan zahtev): probamo ponovo
      if (Date.now() - red.created_at.getTime() >= this.cfg.idempotencyStaleMs) {
        // Vlasnik je nestao (pad procesa): preuzimamo isti posao; jezgro je idempotentno po svom ključu.
        this.log.warn('idempotencija: preuzimanje posle isteka', { kljuc: idemKljuc.slice(0, 8) });
        return this.izvrsi(fiscal, auth, idemKljuc, kljuc, red.request_time ?? red.created_at, izvrsilac);
      }
      throw new ApiProblem(409, 'request_in_progress', 'Zahtev sa ovim Idempotency-Key je još u obradi; ponovite uskoro.', undefined, { 'Retry-After': '1' });
    }
    throw new ApiProblem(409, 'request_in_progress', 'Zahtev sa ovim Idempotency-Key je još u obradi; ponovite uskoro.', undefined, { 'Retry-After': '1' });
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

  // ───────── plan: sve provere koje ne traže upis, pa tek onda rezervacija ključa ─────────

  private async pripremi(fiscal: OrgFiscal, auth: Autentifikacija, kljuc: string, idemKljuc: string, telo: ZahtevZaRacunApi): Promise<Izvrsilac> {
    const svc = fiscal.service;
    if (telo.type === 'copy') return this.planKopije(fiscal, kljuc, telo);
    if (telo.type === 'refund') return this.planRefundacije(fiscal, kljuc, telo);
    return this.planProdaje(fiscal, auth, kljuc, idemKljuc, telo, svc);
  }

  private async planProdaje(fiscal: OrgFiscal, auth: Autentifikacija, kljuc: string, idemKljuc: string, b: ProdajaApi, svc: OrgFiscal['service']): Promise<Izvrsilac> {
    if (b.type === 'training' && auth.okruzenje !== 'test') {
      throw new ApiProblem(422, 'training_requires_test_key', 'Račun za obuku se izdaje samo test_ ključem, na sandbox prodajnom mestu.');
    }
    const mesta = await fiscal.mesta();
    if (!mesta.some((m) => m.mesto.id === b.sales_point_id)) {
      throw new ApiProblem(404, 'sales_point_not_found', 'Prodajno mesto ne postoji za ovaj ključ (test_ ključ vidi samo sandbox, live_ samo produkciju).');
    }
    // Bez prave porudžbine ista prodaja pod novim Idempotency-Key bila bi drugi račun.
    if (auth.okruzenje === 'live' && !b.order_ref?.trim()) {
      throw new ApiProblem(422, 'order_ref_required', 'Za live_ ključ je obavezan order_ref: ista porudžbina ne sme dobiti drugi račun.');
    }
    zahtevJezgra(b, kljuc, b.sales_point_id, this.sat.sad(), idemKljuc); // samo provera iznosa; baca ApiProblem
    const vrsta = b.type === 'proforma' ? 'Proforma' : b.type === 'advance' ? 'Advance' : 'Normal';
    return async (vreme) => ({ glavni: await svc.izdaj(zahtevJezgra(b, kljuc, b.sales_point_id, vreme, idemKljuc), { vrsta }) });
  }

  private async planKopije(fiscal: OrgFiscal, kljuc: string, b: KopijaApi): Promise<Izvrsilac> {
    await this.trebaOriginal(fiscal, b.reference.original_invoice_number);
    return async () => ({ glavni: await fiscal.service.kopija(b.reference.original_invoice_number, { kljuc }) });
  }

  private async planRefundacije(fiscal: OrgFiscal, kljuc: string, b: RefundacijaApi): Promise<Izvrsilac> {
    await this.trebaOriginal(fiscal, b.reference.original_invoice_number);
    const stavke = stavkeRefundacijeIzTela(b);
    const placanja = placanjaRefundacijeIzTela(b);
    return async () => {
      const [glavni, kopija] = await fiscal.service.refundiraj(b.reference.original_invoice_number, {
        kljuc,
        kupac: { buyerId: b.buyer.id, ...(b.buyer.cost_center_id ? { buyerCostCenterId: b.buyer.cost_center_id } : {}) },
        ...(stavke ? { stavke } : {}),
        ...(placanja ? { placanja } : {}),
        ...(b.cashier ? { kasir: b.cashier } : {}),
      });
      return { glavni: glavni as ZapisRacuna, ...(kopija ? { kopija } : {}) };
    };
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

  // ───────── idempotencija ─────────

  private async rezervisi(
    auth: Autentifikacija,
    kljuc: string,
    hes: string,
  ): Promise<{ vlasnik: true; vreme: Date } | { vlasnik: false; red: RedKljuca }> {
    return this.db.uOrganizaciji(auth.organizationId, async (tx) => {
      const ubaceno = await tx.query<{ request_time: Date }>(
        `INSERT INTO idempotency_keys (organization_id, scope, idem_key, body_hash, environment, request_time)
         VALUES ($1, 'api', $2, $3, $4, now())
         ON CONFLICT (organization_id, scope, idem_key) DO NOTHING
         RETURNING request_time`,
        [auth.organizationId, kljuc, hes, auth.okruzenje],
      );
      const prvi = ubaceno.rows[0];
      if (prvi) return { vlasnik: true as const, vreme: prvi.request_time };
      const r = await tx.query<RedKljuca>(
        `SELECT body_hash, environment, receipt_id, request_time, created_at
           FROM idempotency_keys WHERE scope = 'api' AND idem_key = $1`,
        [kljuc],
      );
      const red = r.rows[0];
      // Red je nestao između dve naredbe (vlasnik ga je oslobodio): ponovo ćemo pokušati rezervaciju.
      if (!red) return { vlasnik: false as const, red: { body_hash: hes, environment: auth.okruzenje, receipt_id: null, request_time: null, created_at: new Date() } };
      return { vlasnik: false as const, red };
    });
  }

  private async pricekaj(auth: Autentifikacija, kljuc: string): Promise<{ tip: 'gotovo'; racunId: string } | { tip: 'oslobodjen' } | { tip: 'istek' }> {
    const rok = Date.now() + this.cfg.idempotencyWaitMs;
    while (Date.now() < rok) {
      await spavaj(40);
      const r = await this.db.uOrganizaciji(auth.organizationId, (tx) =>
        tx.query<{ receipt_id: string | null }>(`SELECT receipt_id FROM idempotency_keys WHERE scope = 'api' AND idem_key = $1`, [kljuc]),
      );
      const red = r.rows[0];
      if (!red) return { tip: 'oslobodjen' };
      if (red.receipt_id) return { tip: 'gotovo', racunId: red.receipt_id };
    }
    return { tip: 'istek' };
  }

  private async izvrsi(fiscal: OrgFiscal, auth: Autentifikacija, idemKljuc: string, kljuc: string, vreme: Date, izvrsilac: Izvrsilac): Promise<IshodKreiranja> {
    try {
      const { glavni, kopija } = await izvrsilac(vreme);
      await this.db.uOrganizaciji(auth.organizationId, (tx) =>
        tx.query(
          `UPDATE idempotency_keys SET receipt_id = $2, completed_at = now()
            WHERE scope = 'api' AND idem_key = $1 AND receipt_id IS NULL`,
          [idemKljuc, glavni.id],
        ),
      );
      // Jezgro je prodaju našlo pod drugim ključem i vratilo taj zapis: ništa novo nije izdato.
      if (glavni.kljuc !== kljuc) return { racun: await this.prikazi(fiscal, auth, glavni), ponovljen: true };
      return { racun: await this.sastavi(fiscal, auth, glavni, kopija), ponovljen: false };
    } catch (e) {
      // Poslovna greška pre nego što je išta zapisano: ključ se oslobađa da klijent može da ispravi zahtev.
      // Ako zapis već postoji (jezgro je rezervisalo ključ), red ostaje i ponovljen zahtev ga nastavlja.
      if (e instanceof ApiProblem || jeFiskalnaGreska(e)) {
        const postoji = await fiscal.skladiste.poKljucu(kljuc);
        if (!postoji) {
          await this.db.uOrganizaciji(auth.organizationId, (tx) =>
            tx.query(`DELETE FROM idempotency_keys WHERE scope = 'api' AND idem_key = $1 AND receipt_id IS NULL`, [idemKljuc]),
          );
        }
      }
      throw e;
    }
  }

  private async ponovi(fiscal: OrgFiscal, auth: Autentifikacija, racunId: string): Promise<IshodKreiranja> {
    const z = await fiscal.skladiste.procitaj(racunId);
    if (!z) throw new ApiProblem(500, 'internal_error', 'Račun za ovaj ključ nije pronađen.');
    return { racun: await this.prikazi(fiscal, auth, z), ponovljen: true };
  }

  private async prikazi(fiscal: OrgFiscal, auth: Autentifikacija, z: ZapisRacuna): Promise<RacunSaKopijomApi> {
    let kopija: ZapisRacuna | undefined;
    if (z.transakcija === 'Refund' && z.vrsta !== 'Copy') kopija = await fiscal.skladiste.poKljucu(`${z.kljuc}:kopija`);
    return this.sastavi(fiscal, auth, z, kopija);
  }

  private async sastavi(fiscal: OrgFiscal, auth: Autentifikacija, z: ZapisRacuna, kopija?: ZapisRacuna): Promise<RacunSaKopijomApi> {
    const okruzenje = MESTA_ZA_KLJUC[auth.okruzenje];
    const ids = [z, kopija].flatMap((x) => (x ? [x.id, ...(x.originalId ? [x.originalId] : [])] : []));
    const javni = await fiscal.skladiste.javniIdovi(ids);
    const glavni: RacunApi = prikaziRacun(z, okruzenje, javni);
    return { ...glavni, copy: kopija ? prikaziRacun(kopija, okruzenje, javni) : null };
  }
}
