import { FiskalnaGreska, type Logger } from '@e-most/fiskalno-jezgro';
import pg from 'pg';
import { JsonLogger } from '../ports/json-logger.js';

const { Pool } = pg;

export type Tx = pg.PoolClient;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function jeUuid(v: string): boolean {
  return UUID.test(v);
}

export interface DbOpcije {
  connectionString: string;
  max?: number;
  /** Ime aplikacije u pg_stat_activity (api / worker). */
  applicationName?: string;
  /** Najduže čekanje na advisory bravu; posle toga `U_OBRADI` (ponoviti). */
  lockTimeoutMs?: number;
  /** Najduže čekanje na konekciju (nova ili slobodna iz pool-a). */
  connectTimeoutMs?: number;
  /** Za alarm o izgubljenoj bravi. */
  log?: Logger;
}

const PODRAZUMEVANI_LOCK_TIMEOUT_MS = 30_000;
const PODRAZUMEVANI_CONNECT_TIMEOUT_MS = 10_000;
const LOCK_NOT_AVAILABLE = '55P03';
const zauzeto = (): FiskalnaGreska => new FiskalnaGreska('U_OBRADI', 'Ista prodaja se upravo obrađuje; ponovite uskoro.');

/** Nema slobodne konekcije u roku: servis je preopterećen (503), a ne sukob oko iste prodaje (409). */
export class BazaZauzeta extends Error {
  constructor() {
    super('nema slobodne konekcije ka bazi');
    this.name = 'BazaZauzeta';
  }
}

const povezi = (pool: pg.Pool): Promise<pg.PoolClient> =>
  pool.connect().catch((e: unknown) => {
    if (e instanceof Error && e.message.includes('timeout')) throw new BazaZauzeta();
    throw e;
  });

/**
 * Pristup bazi pod ulogom esir_app. Svaka operacija nad podacima tenanta ide kroz `uOrganizaciji`:
 * jedna transakcija, `SET LOCAL app.organization_id` odmah uz BEGIN, pa RLS vidi samo tog tenanta.
 * SET LOCAL važi do kraja transakcije, pa konekcija koja se vrati u pool ne nosi kontekst.
 */
export class Db {
  private readonly pool: pg.Pool;
  /** Poseban pool: posao pod bravom koristi glavni, pa oni koji čekaju bravu ne mogu da ga iscrpe. */
  private readonly brave: pg.Pool;
  /** Rep reda po predmetu u ovom procesu: konekciju za bravu uzima samo prvi, ostali čekaju bez nje. */
  private readonly redovi = new Map<string, Promise<void>>();

  private readonly lockTimeoutMs: number;
  private readonly log: Logger;
  private readonly veza: { connectionString: string; application_name?: string };

  constructor(opcije: DbOpcije) {
    this.lockTimeoutMs = Math.max(1, Math.trunc(opcije.lockTimeoutMs ?? PODRAZUMEVANI_LOCK_TIMEOUT_MS));
    this.log = opcije.log ?? new JsonLogger();
    this.veza = { connectionString: opcije.connectionString, ...(opcije.applicationName ? { application_name: `${opcije.applicationName}-listen` } : {}) };
    const connectionTimeoutMillis = opcije.connectTimeoutMs ?? PODRAZUMEVANI_CONNECT_TIMEOUT_MS;
    this.pool = new Pool({
      connectionString: opcije.connectionString,
      max: opcije.max ?? 20,
      connectionTimeoutMillis,
      ...(opcije.applicationName ? { application_name: opcije.applicationName } : {}),
    });
    // Greška na praznoj konekciji (npr. restart baze) ne sme da obori proces.
    this.pool.on('error', () => undefined);
    this.brave = new Pool({
      connectionString: opcije.connectionString,
      max: opcije.max ?? 20,
      connectionTimeoutMillis,
      // Poluotvorena veza ne sme da zaglavi proveru brave; čekanje na samu bravu prekida `lock_timeout`.
      query_timeout: this.lockTimeoutMs + 5_000,
      keepAlive: true,
      ...(opcije.applicationName ? { application_name: `${opcije.applicationName}-brava` } : {}),
    });
    this.brave.on('error', () => undefined);
  }

  /**
   * Advisory lock po predmetu, zajednički svim procesima nad bazom; traje dok traje `posao`. Ne ugnežđuje se.
   * Brava je na zasebnoj konekciji, pa se posle posla proverava da je još drži: ako je veza u međuvremenu pukla,
   * drugi proces je mogao da radi uporedo, i posao se ne proglašava uspelim.
   * Pozivi istog procesa za isti predmet idu redom (FIFO) i bez konekcije, da čekaoci na jednu porudžbinu ne
   * bi iscrpli pool; `lockTimeoutMs` važi za ukupno čekanje.
   */
  async podBravom<T>(predmet: string, posao: () => Promise<T>): Promise<T> {
    const pocetak = Date.now();
    const prethodni = this.redovi.get(predmet);
    let pusti = (): void => undefined;
    const moj = new Promise<void>((r) => (pusti = r));
    const rep = prethodni ? prethodni.then(() => moj) : moj;
    this.redovi.set(predmet, rep);
    void rep.then(() => {
      if (this.redovi.get(predmet) === rep) this.redovi.delete(predmet);
    });
    try {
      if (prethodni) await this.sacekaj(prethodni);
      return await this.saBravom(predmet, Math.max(1, this.lockTimeoutMs - (Date.now() - pocetak)), posao);
    } finally {
      pusti();
    }
  }

  private async sacekaj(prethodni: Promise<void>): Promise<void> {
    let tajmer: NodeJS.Timeout | undefined;
    const istek = new Promise<never>((_r, odbij) => (tajmer = setTimeout(() => odbij(zauzeto()), this.lockTimeoutMs)));
    try {
      await Promise.race([prethodni, istek]);
    } finally {
      clearTimeout(tajmer);
    }
  }

  private async saBravom<T>(predmet: string, cekanjeMs: number, posao: () => Promise<T>): Promise<T> {
    const c = await povezi(this.brave);
    const prekid = (): void => undefined;
    c.on('error', prekid);
    let ispravna = true;
    let potvrdjeno = false;
    try {
      // Jedan odlazak do baze. Posao može da čeka PFR; transakcija koja samo drži bravu ne sme zbog toga da bude prekinuta.
      await c.query(`BEGIN; SET LOCAL idle_in_transaction_session_timeout = 0; SET LOCAL lock_timeout = ${Math.trunc(cekanjeMs)}`);
      try {
        await c.query({ name: 'brava', text: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', values: [predmet] });
      } catch (e) {
        if ((e as { code?: string }).code === LOCK_NOT_AVAILABLE) throw zauzeto();
        throw e;
      }
      const rezultat = await posao();
      // Brava traje koliko i transakcija: uspešan COMMIT dokazuje da je veza, pa i brava, izdržala ceo posao.
      potvrdjeno = true;
      if (!(await this.potvrdi(c))) {
        ispravna = false;
        // Predmet se ne loguje (nosi broj porudžbine).
        this.log.error('fiskal: alarm: brava je izgubljena dok je posao trajao', { alarm: 'brava_izgubljena' });
        throw new FiskalnaGreska('BRAVA_IZGUBLJENA', 'Veza sa bazom je prekinuta tokom obrade; ponovite zahtev.');
      }
      return rezultat;
    } finally {
      if (!potvrdjeno && !(await this.potvrdi(c))) ispravna = false;
      c.removeListener('error', prekid);
      c.release(!ispravna);
    }
  }

  private async potvrdi(c: pg.PoolClient): Promise<boolean> {
    try {
      // Prekinuta transakcija na COMMIT odgovara ROLLBACK-om.
      return (await c.query('COMMIT')).command === 'COMMIT';
    } catch {
      return false;
    }
  }

  async uOrganizaciji<T>(organizationId: string, posao: (tx: Tx) => Promise<T>): Promise<T> {
    if (!jeUuid(organizationId)) throw new Error('organization_id nije uuid');
    const tx = await povezi(this.pool);
    try {
      // Literal je bezbedan jer je uuid proveren gore (SET ne prima parametre); obe naredbe u jednom odlasku.
      await tx.query(`BEGIN; SET LOCAL app.organization_id = '${organizationId.toLowerCase()}'`);
      const rezultat = await posao(tx);
      await tx.query('COMMIT');
      return rezultat;
    } catch (e) {
      try {
        await tx.query('ROLLBACK');
      } catch {
        // konekcija je već pokvarena; pool će je odbaciti
      }
      throw e;
    } finally {
      tx.release();
    }
  }

  /** Samo za SECURITY DEFINER funkcije (prijava ključa, pregled posla) i zdravlje: bez konteksta tenanta. */
  async bezOrganizacije<T extends pg.QueryResultRow>(sql: string, parametri: unknown[] = []): Promise<T[]> {
    const c = await povezi(this.pool);
    let neispravna = true;
    try {
      const r = await c.query<T>(sql, parametri);
      neispravna = false;
      return r.rows;
    } finally {
      c.release(neispravna);
    }
  }

  /**
   * LISTEN na zasebnoj konekciji; posle prekida se sama povezuje ponovo i zove `naPovezano` (obaveštenja iz
   * prekida su izgubljena, pa pozivalac tada sam proveri stanje). Vraća funkciju za zatvaranje.
   */
  slusaj(kanal: string, naPoruku: (poruka: string) => void, naPovezano: () => void): () => Promise<void> {
    if (!/^[a-z_]+$/.test(kanal)) throw new Error('neispravno ime kanala');
    let klijent: pg.Client | undefined;
    let tajmer: NodeJS.Timeout | undefined;
    let zatvoreno = false;
    const povezi = async (): Promise<void> => {
      const c = new pg.Client({ ...this.veza, keepAlive: true });
      klijent = c;
      let prekinut = false;
      const ponovo = (): void => {
        if (prekinut || zatvoreno) return;
        prekinut = true;
        klijent = undefined;
        void c.end().catch(() => undefined);
        tajmer = setTimeout(() => void povezi(), 1_000);
      };
      c.on('error', ponovo);
      c.on('end', ponovo);
      c.on('notification', (n) => naPoruku(n.payload ?? ''));
      try {
        await c.connect();
        await c.query(`LISTEN ${kanal}`);
        if (!zatvoreno) naPovezano();
      } catch {
        ponovo();
      }
    };
    const prvo = povezi();
    return async () => {
      zatvoreno = true;
      if (tajmer) clearTimeout(tajmer);
      await prvo;
      await klijent?.end().catch(() => undefined);
    };
  }

  async zatvori(): Promise<void> {
    await Promise.all([this.pool.end(), this.brave.end()]);
  }
}
