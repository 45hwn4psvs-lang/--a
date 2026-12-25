import { randomUUID } from 'node:crypto';
import type { Clock, Logger } from '@e-most/fiskalno-jezgro';
import { jeUuid, type Db } from '../db/db.js';
import type { CiljIsporuke, OutboxSink } from './outbox-sink.js';
import { WebhookGreska } from './webhook-sink.js';

export interface PodesavanjeOutboxa {
  /** Istovremene isporuke u procesu, sve organizacije zajedno. */
  konkurentnost: number;
  /** Najviše istovremenih isporuka na jednu adresu. */
  poAdresi: number;
  /** Koliko događaja se preuzima odjednom. */
  grupa: number;
  /** Rezervni obilazak kad obaveštenje iz baze izostane, i za dospele ponovne pokušaje. */
  pollMs: number;
  zakupMs: number;
  /** Rok jedne isporuke; ne počinje se ako zakup ističe pre toga. */
  rokIsporukeMs: number;
  /** Uzastopni neuspesi posle kojih se adresa privremeno preskače. */
  pragPrekidaca: number;
}

export interface IshodIsporuke {
  isporuceno: number;
  neuspesno: number;
}

const KANAL = 'esir_outbox';
const ISTOVREMENIH_PREUZIMANJA = 4;
const UPIS_POSLE_MS = 10;
const UPIS_ODMAH = 50;
const NAJDUZA_PAUZA_MS = 60_000;

interface Red {
  id: string;
  kind: string;
  event_key: string;
  order_key: string;
  payload: unknown;
  attempts: number;
  created_at: Date;
}

/** Preuzeti događaji jedne porudžbine: isporučuju se redom, jedan po jedan. */
interface Grupa {
  stavke: Red[];
  zakup: string;
  zakupDo: number;
  cilj: CiljIsporuke | undefined;
}

interface Upis {
  uspeh: string[];
  neuspeh: { id: string; kad: Date; greska: string; zakup: string }[];
  pusti: { id: string; zakup: string }[];
}

const prazanUpis = (): Upis => ({ uspeh: [], neuspeh: [], pusti: [] });
const velicina = (u: Upis): number => u.uspeh.length + u.neuspeh.length + u.pusti.length;

interface Organizacija {
  id: string;
  red: Grupa[];
  uToku: number;
  imaJos: boolean;
  preuzima: boolean;
  /** Drugi proces upravo preuzima ovu organizaciju: ne pre ovog trenutka. */
  odlozenoDo: number;
  upis: Upis;
  upisuje: boolean;
  tajmerUpisa: NodeJS.Timeout | undefined;
  /** Prekidač kola po adresi. */
  uzastopnih: number;
  pauzaMs: number;
  otvorenDo: number;
  ukupno: IshodIsporuke;
  cekaju: { kraj: () => void; greska: (e: unknown) => void }[];
}

/**
 * Isporuka outbox-a. Preuzimanje je kratka transakcija pod RLS-om jedne organizacije (zakup sa rokom), HTTP ide van
 * transakcije, a ishodi se upisuju grupno. Redosled važi po porudžbini: kasniji događaj se ne preuzima dok je
 * raniji neisporučen i na odlaganju ili u tuđem zakupu. Isporuka je „bar jednom“: posle pada procesa ili baze
 * događaj može stići ponovo.
 */
export class OutboxDispatcher {
  private readonly organizacije = new Map<string, Organizacija>();
  private uToku = 0;
  private preuzimanja = 0;
  private zaustavljen = false;
  private tajmerPolla: NodeJS.Timeout | undefined;
  private readonly tajmeri = new Set<NodeJS.Timeout>();
  private prestaniSlusanje: (() => Promise<void>) | undefined;
  private zakazano = false;
  pokrenut = false;

  constructor(
    private readonly db: Db,
    private readonly sink: OutboxSink,
    private readonly sat: Clock,
    private readonly log: Logger,
    private readonly p: PodesavanjeOutboxa,
  ) {}

  /** Stalan rad: LISTEN za nove događaje i rezervni obilazak. */
  pokreni(): void {
    if (this.pokrenut) return;
    this.pokrenut = true;
    this.prestaniSlusanje = this.db.slusaj(KANAL, (org) => jeUuid(org) && this.probudi(org), () => void this.obidji());
    const zakazi = (): void => {
      this.tajmerPolla = setTimeout(() => void this.obidji().finally(() => !this.zaustavljen && zakazi()), this.p.pollMs);
    };
    zakazi();
  }

  probudi(org: string): void {
    this.organizacija(org).imaJos = true;
    this.zakazi();
  }

  /** Organizacije sa dospelim događajima (kad isporuka nije stalna, pita obilazak worker-a). */
  async organizacijeSaPorukama(): Promise<string[]> {
    const r = await this.db.bezOrganizacije<{ esir_outbox_orgs: string }>('SELECT esir_outbox_orgs($1, $2)', [this.sat.sad(), this.sink.zahtevaCilj === true]);
    return r.map((x) => x.esir_outbox_orgs);
  }

  /** Isporučuje sve što je organizaciji sada dospelo i vraća se kad su ishodi upisani. */
  async isporuciOrganizaciju(org: string): Promise<IshodIsporuke> {
    const o = this.organizacija(org);
    const pre = { ...o.ukupno };
    await new Promise<void>((kraj, greska) => {
      o.cekaju.push({ kraj, greska });
      this.probudi(org);
    });
    return { isporuceno: o.ukupno.isporuceno - pre.isporuceno, neuspesno: o.ukupno.neuspesno - pre.neuspesno };
  }

  /** Ne preuzima više, sačeka isporuke u toku, upiše ishode i vrati zakupe neposlatih. */
  async zaustavi(): Promise<void> {
    if (this.zaustavljen) return;
    this.zaustavljen = true;
    if (this.tajmerPolla) clearTimeout(this.tajmerPolla);
    for (const t of this.tajmeri) clearTimeout(t);
    await this.prestaniSlusanje?.();
    for (const o of this.organizacije.values()) this.vratiRed(o);
    const rok = Date.now() + this.p.rokIsporukeMs + 5_000;
    const zauzet = (): boolean => [...this.organizacije.values()].some((o) => o.uToku > 0 || o.preuzima || o.upisuje);
    while (zauzet() && Date.now() < rok) await new Promise((r) => setTimeout(r, 10));
    for (const o of this.organizacije.values()) {
      this.vratiRed(o);
      await this.upisi(o);
    }
    this.sink.zatvori?.();
  }

  private async obidji(): Promise<void> {
    try {
      for (const org of await this.organizacijeSaPorukama()) this.organizacija(org).imaJos = true;
      this.zakazi();
    } catch (e) {
      this.log.error('outbox: pregled nije uspeo', { greska: e instanceof Error ? e.name : 'nepoznata' });
    }
  }

  private organizacija(id: string): Organizacija {
    let o = this.organizacije.get(id);
    if (!o) {
      o = {
        id, red: [], uToku: 0, imaJos: false, preuzima: false, odlozenoDo: 0, upis: prazanUpis(), upisuje: false, tajmerUpisa: undefined,
        uzastopnih: 0, pauzaMs: 0, otvorenDo: 0, ukupno: { isporuceno: 0, neuspesno: 0 }, cekaju: [],
      };
      this.organizacije.set(id, o);
    }
    return o;
  }

  private zakazi(): void {
    if (this.zakazano) return;
    this.zakazano = true;
    setImmediate(() => {
      this.zakazano = false;
      this.pokreniPosao();
    });
  }

  private posle(ms: number, posao: () => void): void {
    const t = setTimeout(() => {
      this.tajmeri.delete(t);
      posao();
    }, ms);
    this.tajmeri.add(t);
  }

  private otvoren(o: Organizacija): boolean {
    return this.sat.sad().getTime() < o.otvorenDo;
  }

  /** Posle praga neuspeha adresa dobija po jedan probni zahtev dok jedan ne uspe. */
  private mesta(o: Organizacija): number {
    return o.uzastopnih >= this.p.pragPrekidaca ? 1 : this.p.poAdresi;
  }

  private pokreniPosao(): void {
    const sve = [...this.organizacije.values()];
    if (!this.zaustavljen) {
      for (const o of sve) {
        if (this.preuzimanja >= ISTOVREMENIH_PREUZIMANJA) break;
        const proba = o.uzastopnih >= this.p.pragPrekidaca;
        if (!o.imaJos || o.preuzima || this.otvoren(o) || Date.now() < o.odlozenoDo || o.red.length >= this.mesta(o) || (proba && o.uToku > 0)) continue;
        void this.preuzmi(o, proba ? 1 : this.p.grupa);
      }
      // Kružno po organizacijama, po jedna grupa: nijedna ne zauzima sva mesta.
      let ima = true;
      while (ima && this.uToku < this.p.konkurentnost) {
        ima = false;
        for (const o of sve) {
          if (this.uToku >= this.p.konkurentnost) break;
          if (o.uToku >= this.mesta(o) || this.otvoren(o)) continue;
          const g = o.red.shift();
          if (!g) continue;
          ima = true;
          void this.isporuciGrupu(o, g);
          // Ko je dobio mesto ide na kraj reda za sledeći put.
          this.organizacije.delete(o.id);
          this.organizacije.set(o.id, o);
        }
      }
    }
    for (const o of sve) this.javiMirnima(o);
  }

  private javiMirnima(o: Organizacija): void {
    if (!o.cekaju.length) return;
    const ceka = o.red.length > 0 || o.uToku > 0 || o.preuzima || o.upisuje || velicina(o.upis) > 0 || (o.imaJos && !this.otvoren(o));
    if (ceka && !this.zaustavljen) return;
    for (const c of o.cekaju.splice(0)) c.kraj();
  }

  private async preuzmi(o: Organizacija, koliko: number): Promise<void> {
    o.preuzima = true;
    o.imaJos = false;
    this.preuzimanja++;
    try {
      const zakup = randomUUID();
      const sad = this.sat.sad();
      const zakupDo = new Date(sad.getTime() + this.p.zakupMs);
      const r = await this.db.uOrganizaciji(o.id, async (tx) => {
        // Preuzimanje iste organizacije ide jedno po jedno (i među procesima), inače bi drugi worker mogao da
        // uzme kasniji događaj porudžbine dok zakup ranijeg još nije potvrđen.
        const b = await tx.query<{ ok: boolean }>(`SELECT pg_try_advisory_xact_lock(hashtextextended('esir-outbox:' || $1::text, 0)) AS ok`, [o.id]);
        if (!b.rows[0]?.ok) return 'zauzeto' as const;
        const c = await tx.query<{ url: string; secret_ref: string }>('SELECT url, secret_ref FROM webhook_endpoints WHERE organization_id = $1 AND active', [o.id]);
        const x = c.rows[0];
        if (!x && this.sink.zahtevaCilj) return { redovi: [], cilj: undefined };
        const d = await tx.query<Red>(
          `WITH c AS (
             SELECT o.id FROM outbox o
              WHERE o.organization_id = $1 AND o.processed_at IS NULL
                AND (o.attempts = 0 OR o.available_at <= $2) AND (o.lease_until IS NULL OR o.lease_until <= $2)
                AND NOT EXISTS (
                  SELECT 1 FROM outbox p
                   WHERE p.organization_id = $1 AND p.order_key = o.order_key AND p.processed_at IS NULL AND p.id < o.id
                     AND ((p.attempts > 0 AND p.available_at > $2) OR p.lease_until > $2))
              ORDER BY o.id LIMIT $3 FOR UPDATE SKIP LOCKED)
           UPDATE outbox u SET lease_token = $4, lease_until = $5 FROM c WHERE u.id = c.id
           RETURNING u.id, u.kind, u.event_key, u.order_key, u.payload, u.attempts, u.created_at`,
          [o.id, sad, koliko, zakup, zakupDo],
        );
        return { redovi: d.rows, cilj: x ? { url: x.url, tajnaRef: x.secret_ref } : undefined };
      });
      if (r === 'zauzeto') {
        // `imaJos` ostaje, da niko ne pomisli da je organizacija bez posla.
        o.imaJos = true;
        o.odlozenoDo = Date.now() + 10;
        this.posle(11, () => this.zakazi());
        return;
      }
      const grupe = new Map<string, Grupa>();
      for (const red of r.redovi.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))) {
        let g = grupe.get(red.order_key);
        if (!g) grupe.set(red.order_key, (g = { stavke: [], zakup, zakupDo: zakupDo.getTime(), cilj: r.cilj }));
        g.stavke.push(red);
      }
      o.red.push(...grupe.values());
      if (r.redovi.length >= koliko) o.imaJos = true;
      if (this.zaustavljen) this.vratiRed(o);
    } catch (e) {
      this.log.error('outbox: preuzimanje nije uspelo', { organizacija: o.id, greska: e instanceof Error ? e.name : 'nepoznata' });
      // Sledeći rezervni obilazak pokušava ponovo; ko čeka isporuku dobija grešku.
      for (const c of o.cekaju.splice(0)) c.greska(e);
    } finally {
      o.preuzima = false;
      this.preuzimanja--;
      this.zakazi();
    }
  }

  private async isporuciGrupu(o: Organizacija, g: Grupa): Promise<void> {
    o.uToku++;
    this.uToku++;
    let i = 0;
    try {
      for (; i < g.stavke.length; i++) {
        if (this.zaustavljen || this.otvoren(o) || g.zakupDo - this.sat.sad().getTime() <= this.p.rokIsporukeMs) break;
        const d = g.stavke[i] as Red;
        try {
          await this.sink.dostavi({
            id: d.id, organizationId: o.id, kljuc: d.event_key, vrsta: d.kind, payload: d.payload,
            pokusaj: d.attempts + 1, nastalo: d.created_at, ...(g.cilj ? { cilj: g.cilj } : {}),
          });
          o.upis.uspeh.push(d.id);
          o.ukupno.isporuceno++;
          o.uzastopnih = 0;
          o.pauzaMs = 0;
          o.otvorenDo = 0;
          this.zakaziUpis(o);
        } catch (e) {
          this.neuspeh(o, g, d, e);
          i++;
          break;
        }
      }
    } finally {
      // Ostatak grupe čeka prvi: vraća se zakup, u istom upisu kao i neuspeh ili posle njega.
      for (const d of g.stavke.slice(i)) o.upis.pusti.push({ id: d.id, zakup: g.zakup });
      o.uToku--;
      this.uToku--;
      this.zakaziUpis(o);
      this.zakazi();
    }
  }

  private neuspeh(o: Organizacija, g: Grupa, d: Red, e: unknown): void {
    const sad = this.sat.sad().getTime();
    // Rastući razmak: 30 s × 2^(pokušaj−1), najviše sat vremena.
    const kad = new Date(sad + Math.min(3_600_000, 30_000 * 2 ** d.attempts));
    const greska = (e instanceof WebhookGreska ? e.message : e instanceof Error ? e.name : 'greška').slice(0, 200);
    o.upis.neuspeh.push({ id: d.id, kad, greska, zakup: g.zakup });
    o.ukupno.neuspesno++;
    o.uzastopnih++;
    this.log.warn('outbox: isporuka nije uspela', { organizacija: o.id, vrsta: d.kind, kljuc: d.event_key, pokusaj: d.attempts + 1, greska });
    if (o.uzastopnih >= this.p.pragPrekidaca && !this.otvoren(o)) {
      o.pauzaMs = Math.min(NAJDUZA_PAUZA_MS, o.pauzaMs ? o.pauzaMs * 2 : 1_000);
      o.otvorenDo = sad + o.pauzaMs;
      o.imaJos = true;
      this.vratiRed(o);
      this.posle(o.pauzaMs, () => this.zakazi());
      this.log.warn('outbox: adresa privremeno preskočena', { organizacija: o.id, pauzaMs: o.pauzaMs });
    }
  }

  private vratiRed(o: Organizacija): void {
    for (const g of o.red.splice(0)) for (const d of g.stavke) o.upis.pusti.push({ id: d.id, zakup: g.zakup });
    if (velicina(o.upis)) this.zakaziUpis(o);
  }

  private zakaziUpis(o: Organizacija, ms = UPIS_POSLE_MS): void {
    if (this.zaustavljen || o.upisuje || !velicina(o.upis)) return;
    if (velicina(o.upis) >= UPIS_ODMAH && ms === UPIS_POSLE_MS) {
      void this.upisi(o);
      return;
    }
    if (o.tajmerUpisa) return;
    o.tajmerUpisa = setTimeout(() => void this.upisi(o), ms);
  }

  /** Jedan upis po organizaciji u jednom trenutku, u jednoj transakciji: neuspeh i vraćanje zakupa vide se zajedno. */
  private async upisi(o: Organizacija): Promise<void> {
    if (o.tajmerUpisa) clearTimeout(o.tajmerUpisa);
    o.tajmerUpisa = undefined;
    if (o.upisuje || !velicina(o.upis)) return;
    o.upisuje = true;
    const u = o.upis;
    o.upis = prazanUpis();
    let uspelo = false;
    try {
      await this.db.uOrganizaciji(o.id, async (tx) => {
        if (u.neuspeh.length) {
          // Samo dok je zakup naš: ako ga je preuzeo drugi proces, njegov ishod važi.
          await tx.query(
            `UPDATE outbox o SET attempts = o.attempts + 1, available_at = f.kad, last_error = f.greska, lease_token = NULL, lease_until = NULL
               FROM unnest($1::bigint[], $2::timestamptz[], $3::text[], $4::uuid[]) AS f(id, kad, greska, zakup)
              WHERE o.id = f.id AND o.lease_token = f.zakup AND o.processed_at IS NULL`,
            [u.neuspeh.map((x) => x.id), u.neuspeh.map((x) => x.kad), u.neuspeh.map((x) => x.greska), u.neuspeh.map((x) => x.zakup)],
          );
        }
        if (u.pusti.length) {
          await tx.query(
            `UPDATE outbox o SET lease_token = NULL, lease_until = NULL
               FROM unnest($1::bigint[], $2::uuid[]) AS f(id, zakup)
              WHERE o.id = f.id AND o.lease_token = f.zakup AND o.processed_at IS NULL`,
            [u.pusti.map((x) => x.id), u.pusti.map((x) => x.zakup)],
          );
        }
        if (u.uspeh.length) {
          // Isporučen je isporučen, čiji god da je zakup sada.
          await tx.query(
            `UPDATE outbox SET processed_at = $2, attempts = attempts + 1, last_error = NULL, lease_token = NULL, lease_until = NULL
              WHERE id = ANY($1::bigint[]) AND processed_at IS NULL`,
            [u.uspeh, this.sat.sad()],
          );
        }
      });
      uspelo = true;
    } catch (e) {
      this.log.error('outbox: upis ishoda nije uspeo', { organizacija: o.id, greska: e instanceof Error ? e.name : 'nepoznata' });
      o.upis = { uspeh: [...u.uspeh, ...o.upis.uspeh], neuspeh: [...u.neuspeh, ...o.upis.neuspeh], pusti: [...u.pusti, ...o.upis.pusti] };
      // Ko čeka isporuku ne čeka oporavak baze; bez upisa zakup istekne i događaj ide ponovo.
      for (const c of o.cekaju.splice(0)) c.greska(e);
    } finally {
      o.upisuje = false;
    }
    if (uspelo) {
      // Upis može da oslobodi naredne događaje iste porudžbine.
      o.imaJos = true;
      this.zakaziUpis(o);
      this.zakazi();
    } else {
      this.zakaziUpis(o, 500);
    }
  }
}
