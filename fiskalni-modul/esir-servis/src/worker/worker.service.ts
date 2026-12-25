import { Inject, Injectable, type BeforeApplicationShutdown, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Clock, Logger } from '@e-most/fiskalno-jezgro';
import { CLOCK, CONFIG, DB, DISPECER, LOGGER, POCETNI_OBILAZAK } from '../app/tokens.js';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { FiscalFactory, type OrgFiscal } from '../fiskal/fiscal-factory.js';
import type { OutboxDispatcher } from './outbox-dispatcher.js';
import { Mesta, Rasporedjivac, type PosaoNaAdresi } from './uporedo.js';
import { MESTA_ZA_KLJUC } from '../tenancy/api-keys.js';

export interface IshodObilaska {
  organizacija: string;
  /** `oporavi()`: zaglavljeni upućeni na proveru, nastavljeni i dopunjeni. */
  oporavljeno: number;
  proveraKodPU: number;
  ponovljeno: number;
  izdato: number;
  /** Naknadne provere kod PU (+15 min, +24 h): zatvorene, novonađeni računi i bez odgovora. */
  naknadno: { provereno: number; nadjeno: number; nejasno: number };
  /** Zapisi sa nepoznatim ishodom starijim od 30 min (svaki se i loguje). */
  nerazreseniDugo: number;
  isporuceno: number;
  neuspesno: number;
}

/** Nerazrešen ishod stariji od ovoga je za alarm; isti zapis se ponavlja na svakih toliko. */
const PRAG_NERAZRESENOG_MS = 30 * 60_000;
/** Koliko gašenje čeka poslove u toku; preko toga je isto kao pad, koji oporavak pokriva. */
const ROK_GASENJA_MS = 30_000;

/** Ima li u okruženju posla za jezgro, i otvorenih zapisa bez prodajnog mesta. */
interface PosaoOrganizacije {
  okruzenja: Set<string>;
  bezMesta: boolean;
}

/** Otvoreni zapisi (indeks `receipts_open_idx`), nedovršeni i dospele naknadne provere, po okruženju mesta. */
const POSAO_PO_OKRUZENJU = `
  SELECT DISTINCT s.environment FROM (
    SELECT store FROM receipts
     WHERE state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED')
    UNION ALL
    SELECT r.store FROM receipt_finalization f
      JOIN receipts r ON r.organization_id = f.organization_id AND r.id = f.receipt_id
     WHERE f.finished_at IS NULL
    UNION ALL
    SELECT r.store FROM late_check_pending p
      JOIN receipts r ON r.organization_id = p.organization_id AND r.id = p.receipt_id
     WHERE p.done_at IS NULL AND p.resolved_at <= $1::timestamptz - interval '15 minutes'
       AND esir_late_check_candidate(r.state, r.attempts, r.payload) AND esir_late_check_due(r.organization_id, r.id, r.updated_at, $1)
  ) x LEFT JOIN sales_points s ON s.id::text = x.store`;

/**
 * Pozadinski proces (ADR (c), (d)): odmah po startu pa periodično, po organizaciji
 *  0. oporavlja posle pada (`oporavi`): zaglavljene zapise i izdate bez događaja ili lanca,
 *  1. proverava kod PU zapise sa nepoznatim ishodom, ali tek posle perioda mirovanja (V-PFR ne odbacuje duplikate, E-06),
 *  2. ponavlja zapise koji sigurno nisu stigli do PFR-a, posle GET-a i sa novim RequestId-em,
 *  3. posle razrešenja (+15 min, +24 h) ponovo pita PU za sve RequestId-eve i prijavljuje predugo nerazrešene,
 *  4. isporučuje događaje iz outbox tabele (u stalnom radu to radi `OutboxDispatcher`, nezavisno od obilaska).
 * Organizacije sa poslom nalazi preko SECURITY DEFINER funkcije; dalje radi isključivo pod RLS-om te organizacije.
 */
@Injectable()
export class WorkerService implements OnModuleInit, BeforeApplicationShutdown, OnApplicationShutdown {
  private tajmer: NodeJS.Timeout | undefined;
  private trazi = false;
  private zaustavljen = false;
  private poslednjaProvera = new Map<string, number>();
  private poslednjiAlarm = new Map<string, number>();
  private readonly raspored: Rasporedjivac;
  private readonly mesta: Mesta;
  /** Organizacije čija obrada traje: sledeći obilazak ih preskače, a ostale ne čeka. */
  private readonly uToku = new Map<string, Promise<IshodObilaska | undefined>>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(FiscalFactory) private readonly factory: FiscalFactory,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(CLOCK) private readonly sat: Clock,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(DISPECER) private readonly dispecer: OutboxDispatcher,
    @Inject(POCETNI_OBILAZAK) private readonly pocetniObilazak: boolean,
  ) {
    this.raspored = new Rasporedjivac(cfg.worker);
    this.mesta = new Mesta(cfg.worker.organizacija);
  }

  onModuleInit(): void {
    const zakazi = (ms: number): void => {
      this.tajmer = setTimeout(() => {
        // Ne čeka se kraj obilaska: spora organizacija ne sme da odloži sledeći pregled posla.
        void this.obidji();
        if (!this.zaustavljen) zakazi(this.cfg.workerIntervalMs);
      }, ms);
      this.tajmer.unref();
    };
    zakazi(this.pocetniObilazak ? 0 : this.cfg.workerIntervalMs);
  }

  /** Pre zatvaranja baze: neraspoređeni poslovi se odbacuju, a oni u toku dovršavaju. */
  async beforeApplicationShutdown(): Promise<void> {
    this.onApplicationShutdown();
    let tajmer: NodeJS.Timeout | undefined;
    const rok = new Promise<void>((r) => (tajmer = setTimeout(r, ROK_GASENJA_MS)));
    await Promise.race([Promise.allSettled(this.uToku.values()), rok]);
    clearTimeout(tajmer);
  }

  onApplicationShutdown(): void {
    this.zaustavljen = true;
    if (this.tajmer) clearTimeout(this.tajmer);
    this.raspored.zaustavi();
  }

  /**
   * Jedan obilazak svih organizacija sa poslom (osim onih čija obrada još traje); vraća se kad su pokrenute gotove.
   * Ne baca: greška jedne organizacije ne zaustavlja ostale.
   */
  async obidji(): Promise<IshodObilaska[]> {
    if (this.trazi || this.zaustavljen) return [];
    this.trazi = true;
    const pokrenute: Promise<IshodObilaska | undefined>[] = [];
    try {
      this.ocistiPamcenje();
      const orgs = new Set(
        (await this.db.bezOrganizacije<{ esir_orgs_with_work: string }>('SELECT esir_orgs_with_work($1)', [this.sat.sad()])).map(
          (r) => r.esir_orgs_with_work,
        ),
      );
      // Bez stalne isporuke događaje isporučuje obilazak.
      if (this.dispecer.pokrenut === false) for (const org of await this.dispecer.organizacijeSaPorukama()) orgs.add(org);
      for (const org of orgs) if (!this.uToku.has(org)) pokrenute.push(this.pokreni(org));
    } catch (e) {
      this.log.error('worker: obilazak nije uspeo', { greska: e instanceof Error ? e.name : 'nepoznata' });
    } finally {
      this.trazi = false;
    }
    return (await Promise.all(pokrenute)).filter((x) => x !== undefined);
  }

  private pokreni(org: string): Promise<IshodObilaska | undefined> {
    const p = (async () => {
      await this.mesta.uzmi();
      try {
        return this.zaustavljen ? undefined : await this.obradi(org, true);
      } catch (e) {
        this.log.error('worker: obrada organizacije nije uspela', { organizacija: org, greska: e instanceof Error ? e.name : 'nepoznata' });
        return undefined;
      } finally {
        this.mesta.pusti();
      }
    })().finally(() => this.uToku.delete(org));
    this.uToku.set(org, p);
    return p;
  }

  obradiOrganizaciju(org: string): Promise<IshodObilaska> {
    return this.obradi(org, false);
  }

  private async obradi(org: string, drziMesto: boolean): Promise<IshodObilaska> {
    const ishod: IshodObilaska = { organizacija: org, oporavljeno: 0, proveraKodPU: 0, ponovljeno: 0, izdato: 0,
      naknadno: { provereno: 0, nadjeno: 0, nejasno: 0 }, nerazreseniDugo: 0, isporuceno: 0, neuspesno: 0 };
    const sad = this.sat.sad().getTime();
    const posao = await this.posaoOrganizacije(org);
    // Dok čeka na PFR, organizacija ne zauzima mesto za rad nad bazom.
    const uporedo = async (poslovi: PosaoNaAdresi[]): Promise<void> => {
      if (drziMesto) this.mesta.pusti();
      try {
        await this.raspored.izvrsi(org, poslovi);
      } finally {
        if (drziMesto) await this.mesta.uzmi();
      }
    };
    // Okruženja odvojeno: lanci i ključevi prodaje sandbox-a i produkcije se ne mešaju.
    for (const okruzenje of Object.values(MESTA_ZA_KLJUC)) {
      if (posao.okruzenja.has(okruzenje)) await this.obradiOkruzenje(this.factory.forOrg(org, okruzenje, uporedo), org, sad, ishod);
    }
    if (posao.bezMesta) await this.upozoriNaZapiseBezMesta(org, sad);

    // 4. Isporuka događaja.
    const o = await this.isporuci(org);
    ishod.isporuceno = o.isporuceno;
    ishod.neuspesno = o.neuspesno;
    return ishod;
  }

  /** Jednim upitom: okruženje bez posla se ne obilazi (desetak upita po organizaciji manje po obilasku). */
  private async posaoOrganizacije(org: string): Promise<PosaoOrganizacije> {
    const r = await this.db.uOrganizaciji(org, (tx) => tx.query<{ environment: string | null }>(POSAO_PO_OKRUZENJU, [this.sat.sad()]));
    return {
      okruzenja: new Set(r.rows.flatMap((x) => (x.environment === null ? [] : [x.environment]))),
      bezMesta: r.rows.some((x) => x.environment === null),
    };
  }

  /** Stariji unosi više ništa ne sprečavaju; bez ovoga mape rastu sa svakim zapisom ikad proveravanim. */
  private ocistiPamcenje(): void {
    const sad = this.sat.sad().getTime();
    for (const [k, v] of this.poslednjaProvera) if (sad - v >= this.cfg.reconcileQuietMs) this.poslednjaProvera.delete(k);
    for (const [k, v] of this.poslednjiAlarm) if (sad - v >= PRAG_NERAZRESENOG_MS) this.poslednjiAlarm.delete(k);
  }

  private async obradiOkruzenje(fiscal: OrgFiscal, org: string, sad: number, ishod: IshodObilaska): Promise<void> {
    // 0. Oporavak posle pada (prekinuta slanja, izdati bez događaja).
    const op = await fiscal.service.oporavi();
    ishod.oporavljeno += op.naProveru + op.nastavljeno + op.dovrseno;

    // 1. Nepoznat ishod: provera po RequestId-u, ne pre isteka perioda mirovanja i ne češće od jednom po periodu.
    const nepoznati = await fiscal.skladiste.uStanju(['OUTCOME_UNKNOWN', 'RECONCILING']);
    const dospeli = nepoznati.filter(
      (z) => sad - z.azuriran.getTime() >= this.cfg.reconcileQuietMs && sad - (this.poslednjaProvera.get(z.id) ?? 0) >= this.cfg.reconcileQuietMs,
    );
    await fiscal.service.poProdajama(dospeli, async (z) => {
      this.poslednjaProvera.set(z.id, this.sat.sad().getTime());
      try {
        await fiscal.service.proveriKodPU(z.kljuc);
        ishod.proveraKodPU++;
      } catch (e) {
        this.log.warn('worker: provera kod PU nije uspela', { zapis: z.id, greska: e instanceof Error ? e.name : 'nepoznata' });
      }
    });

    // 2. Ponovno slanje onih koji sigurno nisu stigli (i onih za koje je PU potvrdio da ne postoje).
    const ob = await fiscal.service.obradiNaCekanju();
    ishod.ponovljeno += ob.pokusano;
    ishod.izdato += ob.izdato;

    // 3. Raniji pokušaj je mogao da bude potpisan i posle razrešenja (nalaz 2).
    const n = await fiscal.service.naknadnaProvera();
    ishod.naknadno.provereno += n.provereno;
    ishod.naknadno.nadjeno += n.nadjeno;
    ishod.naknadno.nejasno += n.nejasno;
    ishod.nerazreseniDugo += await this.upozoriNaNerazresene(fiscal, org, sad);
  }

  /**
   * RECONCILING (i nepoznat ishod) stariji od 30 min od poslednjeg slanja, i NOT_FISCALIZED kome ni posle 30 min
   * od prvog pokušaja račun nije izdat.
   */
  private async upozoriNaNerazresene(fiscal: OrgFiscal, org: string, sad: number): Promise<number> {
    let broj = 0;
    for (const z of await fiscal.skladiste.uStanju(['OUTCOME_UNKNOWN', 'RECONCILING', 'NOT_FISCALIZED'])) {
      const neposlat = z.stanje === 'NOT_FISCALIZED';
      const od = ((neposlat ? z.pokusajiSlanja?.[0]?.pocetak : z.pokusajiSlanja?.at(-1)?.pocetak) ?? z.kreiran).getTime();
      if (sad - od < PRAG_NERAZRESENOG_MS) continue;
      broj++;
      this.alarm(neposlat ? 'nefiskalizovan_predugo' : 'reconciling_predugo', z.id, org, sad, Math.floor((sad - od) / 60_000));
    }
    return broj;
  }

  /**
   * Otvoren zapis čije prodajno mesto ne postoji ne vidi nijedan obilazak po okruženju (mesta se ne brišu, pa je
   * ovo greška u podacima): samo alarm, da ne ostane neprimećen.
   */
  private async upozoriNaZapiseBezMesta(org: string, sad: number): Promise<void> {
    const r = await this.db.uOrganizaciji(org, (tx) =>
      tx.query<{ id: string }>(
        `SELECT r.id FROM receipts r
          WHERE r.state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED')
            AND NOT EXISTS (SELECT 1 FROM sales_points s WHERE s.organization_id = r.organization_id AND s.id::text = r.store)`,
      ),
    );
    for (const x of r.rows) this.alarm('zapis_bez_prodajnog_mesta', x.id, org, sad);
  }

  private alarm(alarm: string, zapis: string, organizacija: string, sad: number, minuta?: number): void {
    const kljuc = `${alarm}:${zapis}`;
    if (sad - (this.poslednjiAlarm.get(kljuc) ?? 0) < PRAG_NERAZRESENOG_MS) return;
    this.poslednjiAlarm.set(kljuc, sad);
    this.log.error('fiskal: alarm', { alarm, zapis, organizacija, ...(minuta !== undefined ? { minuta } : {}) });
  }

  /** U stalnom radu samo budi dispečera (brojači ostaju 0); bez njega isporučuje sve dospelo i čeka ishod. */
  private async isporuci(org: string): Promise<{ isporuceno: number; neuspesno: number }> {
    if (!this.dispecer.pokrenut) return this.dispecer.isporuciOrganizaciju(org);
    this.dispecer.probudi(org);
    return { isporuceno: 0, neuspesno: 0 };
  }
}
