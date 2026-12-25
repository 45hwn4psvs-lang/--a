import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from '@nestjs/common';
import type { Clock, Logger } from '@e-most/fiskalno-jezgro';
import { CLOCK, CONFIG, DB, LOGGER, OUTBOX_SINK, POCETNI_OBILAZAK } from '../app/tokens.js';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { FiscalFactory, type OrgFiscal } from '../fiskal/fiscal-factory.js';
import type { OutboxSink } from './outbox-sink.js';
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

const GRUPA_OUTBOXA = 50;
/** Nerazrešen ishod stariji od ovoga je za alarm; isti zapis se ponavlja na svakih toliko. */
const PRAG_NERAZRESENOG_MS = 30 * 60_000;

/**
 * Pozadinski proces (ADR (c), (d)): odmah po startu pa periodično, po organizaciji
 *  0. oporavlja posle pada (`oporavi`): zaglavljene zapise i izdate bez događaja ili lanca,
 *  1. proverava kod PU zapise sa nepoznatim ishodom, ali tek posle perioda mirovanja (V-PFR ne odbacuje duplikate, E-06),
 *  2. ponavlja zapise koji sigurno nisu stigli do PFR-a, posle GET-a i sa novim RequestId-em,
 *  3. posle razrešenja (+15 min, +24 h) ponovo pita PU za sve RequestId-eve i prijavljuje predugo nerazrešene,
 *  4. isporučuje događaje iz outbox tabele.
 * Organizacije sa poslom nalazi preko SECURITY DEFINER funkcije; dalje radi isključivo pod RLS-om te organizacije.
 */
@Injectable()
export class WorkerService implements OnModuleInit, OnApplicationShutdown {
  private tajmer: NodeJS.Timeout | undefined;
  private radi = false;
  private zaustavljen = false;
  private poslednjaProvera = new Map<string, number>();
  private poslednjiAlarm = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(FiscalFactory) private readonly factory: FiscalFactory,
    @Inject(CONFIG) private readonly cfg: Config,
    @Inject(CLOCK) private readonly sat: Clock,
    @Inject(LOGGER) private readonly log: Logger,
    @Inject(OUTBOX_SINK) private readonly sink: OutboxSink,
    @Inject(POCETNI_OBILAZAK) private readonly pocetniObilazak: boolean,
  ) {}

  onModuleInit(): void {
    const zakazi = (ms: number): void => {
      this.tajmer = setTimeout(() => {
        void this.obidji().finally(() => {
          if (!this.zaustavljen) zakazi(this.cfg.workerIntervalMs);
        });
      }, ms);
      this.tajmer.unref();
    };
    zakazi(this.pocetniObilazak ? 0 : this.cfg.workerIntervalMs);
  }

  onApplicationShutdown(): void {
    this.zaustavljen = true;
    if (this.tajmer) clearTimeout(this.tajmer);
  }

  /** Jedan obilazak svih organizacija sa poslom. Ne baca: greška jedne organizacije ne zaustavlja ostale. */
  async obidji(): Promise<IshodObilaska[]> {
    if (this.radi) return [];
    this.radi = true;
    const ishodi: IshodObilaska[] = [];
    try {
      const redovi = await this.db.bezOrganizacije<{ esir_orgs_with_work: string }>('SELECT esir_orgs_with_work($1)', [this.sat.sad()]);
      for (const { esir_orgs_with_work: org } of redovi) {
        try {
          ishodi.push(await this.obradiOrganizaciju(org));
        } catch (e) {
          this.log.error('worker: obrada organizacije nije uspela', { organizacija: org, greska: e instanceof Error ? e.name : 'nepoznata' });
        }
      }
    } catch (e) {
      this.log.error('worker: obilazak nije uspeo', { greska: e instanceof Error ? e.name : 'nepoznata' });
    } finally {
      this.radi = false;
    }
    return ishodi;
  }

  async obradiOrganizaciju(org: string): Promise<IshodObilaska> {
    const ishod: IshodObilaska = { organizacija: org, oporavljeno: 0, proveraKodPU: 0, ponovljeno: 0, izdato: 0,
      naknadno: { provereno: 0, nadjeno: 0, nejasno: 0 }, nerazreseniDugo: 0, isporuceno: 0, neuspesno: 0 };
    const sad = this.sat.sad().getTime();
    // Okruženja odvojeno: lanci i ključevi prodaje sandbox-a i produkcije se ne mešaju.
    for (const okruzenje of Object.values(MESTA_ZA_KLJUC)) await this.obradiOkruzenje(this.factory.forOrg(org, okruzenje), org, sad, ishod);
    await this.upozoriNaZapiseBezMesta(org, sad);

    // 4. Isporuka događaja.
    const o = await this.isporuci(org);
    ishod.isporuceno = o.isporuceno;
    ishod.neuspesno = o.neuspesno;
    return ishod;
  }

  private async obradiOkruzenje(fiscal: OrgFiscal, org: string, sad: number, ishod: IshodObilaska): Promise<void> {
    // 0. Oporavak posle pada (prekinuta slanja, izdati bez događaja).
    const op = await fiscal.service.oporavi();
    ishod.oporavljeno += op.naProveru + op.nastavljeno + op.dovrseno;

    // 1. Nepoznat ishod: provera po RequestId-u, ne pre isteka perioda mirovanja i ne češće od jednom po periodu.
    const nepoznati = await fiscal.skladiste.uStanju(['OUTCOME_UNKNOWN', 'RECONCILING']);
    for (const z of nepoznati) {
      if (sad - z.azuriran.getTime() < this.cfg.reconcileQuietMs) continue;
      const poslednja = this.poslednjaProvera.get(z.id) ?? 0;
      if (sad - poslednja < this.cfg.reconcileQuietMs) continue;
      this.poslednjaProvera.set(z.id, sad);
      try {
        await fiscal.service.proveriKodPU(z.kljuc);
        ishod.proveraKodPU++;
      } catch (e) {
        this.log.warn('worker: provera kod PU nije uspela', { zapis: z.id, greska: e instanceof Error ? e.name : 'nepoznata' });
      }
    }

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

  /** Događaji se zaključavaju sa SKIP LOCKED, pa više workera ne isporučuje isti događaj. */
  private async isporuci(org: string): Promise<{ isporuceno: number; neuspesno: number }> {
    let isporuceno = 0;
    let neuspesno = 0;
    await this.db.uOrganizaciji(org, async (tx) => {
      const r = await tx.query<{ id: string; kind: string; event_key: string; payload: unknown; attempts: number }>(
        `SELECT id, kind, event_key, payload, attempts FROM outbox
          WHERE processed_at IS NULL AND available_at <= $1
          ORDER BY id LIMIT ${GRUPA_OUTBOXA} FOR UPDATE SKIP LOCKED`,
        [this.sat.sad()],
      );
      for (const d of r.rows) {
        try {
          await this.sink.dostavi({ id: d.id, organizationId: org, kljuc: d.event_key, vrsta: d.kind, payload: d.payload, pokusaj: d.attempts + 1 });
          await tx.query('UPDATE outbox SET processed_at = $2, attempts = attempts + 1, last_error = NULL WHERE id = $1', [d.id, this.sat.sad()]);
          isporuceno++;
        } catch (e) {
          // Rastući razmak: 30 s × 2^(pokušaj−1), najviše sat vremena.
          const odlaganje = Math.min(3_600_000, 30_000 * 2 ** d.attempts);
          await tx.query(
            'UPDATE outbox SET attempts = attempts + 1, available_at = $2, last_error = $3 WHERE id = $1',
            [d.id, new Date(this.sat.sad().getTime() + odlaganje), (e instanceof Error ? e.name : 'greška').slice(0, 200)],
          );
          neuspesno++;
        }
      }
    });
    return { isporuceno, neuspesno };
  }
}
