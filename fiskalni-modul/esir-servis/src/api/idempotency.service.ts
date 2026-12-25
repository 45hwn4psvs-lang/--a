import { Inject, Injectable } from '@nestjs/common';
import { jeFiskalnaGreska, type Logger } from '@e-most/fiskalno-jezgro';
import { CONFIG, DB, LOGGER } from '../app/tokens.js';
import type { Config } from '../config.js';
import { BazaZauzeta, type Db } from '../db/db.js';
import type { OrgFiscal } from '../fiskal/fiscal-factory.js';
import type { Autentifikacija } from '../tenancy/api-keys.js';
import { hesTela } from '../util/canonical-json.js';
import { ApiProblem } from './errors.js';

export interface Ishod<T> {
  odgovor: T;
  /** Odgovor na ponovljen zahtev: ništa novo nije izdato. */
  ponovljen: boolean;
}

/** Jedna POST radnja, posle provera koje ne traže upis. */
export interface Plan<T> {
  /** Ključevi jezgra pod kojima radnja upisuje zapise (za oslobađanje Idempotency-Key posle greške). */
  kljucevi: string[];
  izvrsi(vreme: Date): Promise<Ishod<T> & { zapisId: string }>;
  /** Odgovor na ponavljanje, kad je zapis već vezan za ključ. */
  ponovi(zapisId: string, vreme: Date): Promise<T>;
  /** Radnja od više dokumenata: posle greške se ključ veže za prvi upisan, pa je ponavljanje odmah nastavlja. */
  nastavljiva?: boolean;
}

interface RedKljuca {
  body_hash: string;
  environment: 'test' | 'live' | null;
  receipt_id: string | null;
  request_time: Date | null;
  created_at: Date;
}

const spavaj = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const uObradi = (): ApiProblem =>
  new ApiProblem(409, 'request_in_progress', 'Zahtev sa ovim Idempotency-Key je još u obradi; ponovite uskoro.', undefined, { 'Retry-After': '1' });

/**
 * Idempotentnost POST zahteva u dva sloja:
 *  - API sloj (`idempotency_keys`, scope 'api'): isti Idempotency-Key + isti zahtev daje isti ishod, a drugi zahtev 409.
 *    Prvi zahtev je vlasnik i radi posao; istovremeni zahtevi sa istim ključem čekaju njegov rezultat.
 *  - sloj jezgra (scope 'core'): `rezervisiKljuc` pre svakog poziva PFR-a, pa ni prekid usred posla ne pravi dva računa.
 * Trenutak odluke se zapisuje pri prvom prijemu, da ponovljen zahtev napravi identičan dokument za jezgro.
 */
@Injectable()
export class IdempotencyService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(LOGGER) private readonly log: Logger,
  ) {}

  /** `zahtev` je sve što određuje radnju (putanja i telo); okruženje ključa se dodaje ovde. */
  async izvedi<T>(auth: Autentifikacija, fiscal: OrgFiscal, idemKljuc: string, zahtev: object, plan: Plan<T>): Promise<Ishod<T>> {
    const hes = hesTela({ okruzenje: auth.okruzenje, ...zahtev });
    for (let pokusaj = 0; pokusaj < 4; pokusaj++) {
      const rez = await this.rezervisi(auth, idemKljuc, hes);
      if (rez.vlasnik) return this.izvrsi(auth, fiscal, idemKljuc, rez.vreme, plan);

      const red = rez.red;
      if (red.body_hash !== hes) {
        throw new ApiProblem(409, 'idempotency_key_reused', 'Idempotency-Key je već upotrebljen za drugi zahtev.');
      }
      const vreme = red.request_time ?? red.created_at;
      if (red.receipt_id) return { odgovor: await plan.ponovi(red.receipt_id, vreme), ponovljen: true };

      const ishod = await this.pricekaj(auth, idemKljuc);
      if (ishod.tip === 'gotovo') return { odgovor: await plan.ponovi(ishod.racunId, vreme), ponovljen: true };
      if (ishod.tip === 'oslobodjen') continue; // vlasnik je odustao (npr. neispravan zahtev): probamo ponovo
      if (Date.now() - red.created_at.getTime() >= this.cfg.idempotencyStaleMs) {
        // Vlasnik je nestao (pad procesa): preuzimamo isti posao; jezgro je idempotentno po svom ključu.
        this.log.warn('idempotencija: preuzimanje posle isteka', { kljuc: idemKljuc.slice(0, 8) });
        return this.izvrsi(auth, fiscal, idemKljuc, vreme, plan);
      }
      throw uObradi();
    }
    throw uObradi();
  }

  private async rezervisi(auth: Autentifikacija, kljuc: string, hes: string): Promise<{ vlasnik: true; vreme: Date } | { vlasnik: false; red: RedKljuca }> {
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

  private async vezi(auth: Autentifikacija, kljuc: string, zapisId: string): Promise<void> {
    await this.db.uOrganizaciji(auth.organizationId, (tx) =>
      tx.query(
        `UPDATE idempotency_keys SET receipt_id = $2, completed_at = now()
          WHERE scope = 'api' AND idem_key = $1 AND receipt_id IS NULL`,
        [kljuc, zapisId],
      ),
    );
  }

  private async izvrsi<T>(auth: Autentifikacija, fiscal: OrgFiscal, idemKljuc: string, vreme: Date, plan: Plan<T>): Promise<Ishod<T>> {
    try {
      const { zapisId, odgovor, ponovljen } = await plan.izvrsi(vreme);
      await this.vezi(auth, idemKljuc, zapisId);
      return { odgovor, ponovljen };
    } catch (e) {
      // Poslovna greška pre nego što je išta zapisano: ključ se oslobađa da klijent može da ispravi zahtev.
      // Ako zapis već postoji (jezgro je rezervisalo ključ), red ostaje i ponovljen zahtev ga nastavlja.
      if (e instanceof ApiProblem || jeFiskalnaGreska(e)) {
        await this.oslobodi(auth, fiscal, idemKljuc, plan);
      } else if (e instanceof BazaZauzeta) {
        // Baza je i dalje zauzeta: ključ ostaje (preuzima ga ponovljen zahtev), a klijentu ide izvorna greška.
        await this.oslobodi(auth, fiscal, idemKljuc, plan).catch(() => undefined);
      }
      throw e;
    }
  }

  private async oslobodi<T>(auth: Autentifikacija, fiscal: OrgFiscal, idemKljuc: string, plan: Plan<T>): Promise<void> {
    let zapisan: string | undefined;
    for (const k of plan.kljucevi) zapisan ??= (await fiscal.skladiste.poKljucu(k))?.id;
    if (zapisan === undefined) {
      await this.db.uOrganizaciji(auth.organizationId, (tx) =>
        tx.query(`DELETE FROM idempotency_keys WHERE scope = 'api' AND idem_key = $1 AND receipt_id IS NULL`, [idemKljuc]),
      );
    } else if (plan.nastavljiva) {
      await this.vezi(auth, idemKljuc, zapisan);
    }
  }
}
