import {
  FiskalnaGreska,
  izBigInt,
  normalizujZaPretragu,
  statusIzStanja,
  type AvansniLanac,
  type BrojacRacuna,
  type FilterRacuna,
  type PoreskeStope,
  type Rezervacija,
  type RezultatPretrage,
  type Skladiste,
  type StanjeObrade,
  type Stranica,
  type ZapisRacuna,
  type ZapisToka,
  type ZbirRacuna,
} from '@e-most/fiskalno-jezgro';
import type { Db, Tx } from '../db/db.js';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';
import { dekodiraj, kodiraj } from './codec.js';

interface PgGreska {
  code?: string;
  constraint?: string;
}

const greska = (e: unknown): PgGreska => (e && typeof e === 'object' ? (e as PgGreska) : {});

/** Šifre okidača iz migracije 0003. */
const ES_NEPROMENLJIV = 'ES001';
const ES_IDENTITET = 'ES002';

/** Uslov „red pripada okruženju `$n`“ (prodajno mesto je u `store`); bez okruženja propušta sve. */
const uOkruzenju = (n: number, kolona = 'store'): string =>
  `($${n}::text IS NULL OR ${kolona} IN (SELECT id::text FROM sales_points WHERE environment = $${n}))`;

/** Stavke žurnala kao parametar naredbe koja upisuje i zapis. */
const stavkeZurnala = (tok: ZapisToka[]): string =>
  JSON.stringify(tok.map((t) => ({ z: t.zapisId, at: t.vreme.toISOString(), e: t.dogadjaj, f: t.izStanja ?? null, t: t.uStanje ?? null, d: t.detalj ?? null })));

/** `vremeZapisa` iz jezgra; isti izraz je u indeksu `receipts_history_idx`. */
const VREME_ZAPISA = 'coalesce(issued_at, created_at)';

const STANJA: StanjeObrade[] = ['RECEIVED', 'SUBMITTING', 'FISCALIZED', 'REJECTED', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING', 'ZA_PREGLED', 'OTKAZAN'];

/** `normalizujZaPretragu` u SQL-u (NFD bez kvačica, đ → dj, mala slova i van ASCII). */
const zaPretragu = (izraz: string): string =>
  `lower(replace(replace(regexp_replace(normalize(${izraz}, NFD), '[\\u0300-\\u036f\\u0483-\\u0489\\u1ab0-\\u1aff\\u1dc0-\\u1dff\\u20d0-\\u20ff\\ufe20-\\ufe2f]', '', 'g'), 'đ', 'dj'), 'Đ', 'Dj') COLLATE "und-x-icu")`;

const DINARI = `to_char(total_para::numeric / 100, 'FM99999999999999990.00')`;
/** Polja u kojima se traži tekst (ista kao u `odgovaraFilteru`). */
const POLJA_PRETRAGE = [
  'pfr_number',
  'order_ref',
  `payload->'pripremljen'->'kupac'->>'buyerId'`,
  `payload->>'brojUMinimaxu'`,
  'cashier',
  DINARI,
  `replace(${DINARI}, '.', ',')`,
];

/** `odgovaraFilteru` kao uslov nad `receipts`; `$1…` su u `parametri`. */
function uslovFiltera(f: FilterRacuna, okruzenje: OkruzenjeMesta | undefined): { uslov: string; parametri: unknown[] } {
  const parametri: unknown[] = [];
  const p = (v: unknown): string => `$${parametri.push(v)}`;
  const env = p(okruzenje ?? null);
  const uslovi = [`(${env}::text IS NULL OR store IN (SELECT id::text FROM sales_points WHERE environment = ${env}))`];
  if (f.od) uslovi.push(`${VREME_ZAPISA} >= ${p(f.od)}`);
  if (f.do) uslovi.push(`${VREME_ZAPISA} < ${p(f.do)}`);
  const jedanOd = (kolona: string, lista: readonly string[] | undefined): void => {
    if (lista?.length) uslovi.push(`${kolona} = ANY(${p(lista)}::text[])`);
  };
  jedanOd('store', f.prodavnica);
  jedanOd('fiscal_place_id', f.fiskalnoMesto);
  jedanOd('channel', f.kanal);
  jedanOd('location', f.lokacija);
  jedanOd('cashier', f.kasir);
  jedanOd('invoice_type', f.vrsta);
  jedanOd('transaction_type', f.transakcija);
  jedanOd('signing', f.potpis);
  if (f.status?.length) uslovi.push(`state = ANY(${p(STANJA.filter((s) => f.status?.includes(statusIzStanja(s))))}::text[])`);
  if (f.placanje?.length) {
    uslovi.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'pripremljen'->'placanja') pl WHERE pl->>'vrsta' = ANY(${p(f.placanje.map(String))}::text[]))`);
  }
  if (f.iznosOd !== undefined) uslovi.push(`total_para >= ${p(f.iznosOd)}`);
  if (f.iznosDo !== undefined) uslovi.push(`total_para <= ${p(f.iznosDo)}`);
  if (f.tekst?.trim()) {
    const q = p(normalizujZaPretragu(f.tekst.trim()));
    uslovi.push(`(${POLJA_PRETRAGE.map((x) => `strpos(${zaPretragu(x)}, ${q}) > 0`).join(' OR ')})`);
  }
  return { uslov: uslovi.join(' AND '), parametri };
}

/**
 * Skladište jezgra nad PostgreSQL-om, za jednu organizaciju. Svaka metoda je jedna transakcija sa
 * `SET LOCAL app.organization_id`, pa i pogrešan upit ne može da vidi ni da upiše tuđi red (RLS).
 *
 * - `rezervisiKljuc`: atomično preko jedinstvenog ključa (organizacija, scope 'core', ključ).
 * - `sacuvaj`: prva verzija je INSERT, svaka sledeća UPDATE ... WHERE version = prethodna (inače KONFLIKT_VERZIJE).
 *   Izdat račun (sa PFR brojem) baza ne dozvoljava da se menja: okidač ES001 postaje NEPROMENLJIV_ZAPIS.
 * - Nova refundacija (i avansna) se upisuje pod advisory lock-om po (organizacija, original ili lanac), uz proveru
 *   ostalih refundacija u istoj transakciji. Lock traje samo koliko upis, nikad preko PFR poziva.
 * - Sa zadatim okruženjem (ključ test_ / live_, ili obilazak workera) liste, avansni lanci i ključevi prodaje vide
 *   samo to okruženje.
 * - `zakljucano`: advisory lock po prodaji, zajednički API-ju i workeru.
 * - `pretrazi` i `zbir`: filter liste se izvršava u bazi (ništa se ne učitava da bi se filtriralo u procesu).
 */
export class PgSkladiste implements Skladiste {
  private readonly javni = new Map<string, string>();
  private readonly kesStopa = new Map<string, PoreskeStope>();

  constructor(
    private readonly db: Db,
    readonly organizationId: string,
    private readonly okruzenje?: OkruzenjeMesta,
  ) {}

  zakljucano<T>(predmet: string, posao: () => Promise<T>): Promise<T> {
    return this.db.podBravom(`brava:${this.organizationId}:${predmet}`, posao);
  }

  private u<T>(posao: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.uOrganizaciji(this.organizationId, posao);
  }

  async rezervisiKljuc(kljuc: string, hesTela: string, zapisId: string): Promise<Rezervacija> {
    // Ključ prodaje (`prodaja:…`) povraćaja avansa ne sadrži prodajno mesto, pa sandbox ima svoj prostor imena.
    if (this.okruzenje === 'sandbox' && kljuc.startsWith('prodaja:')) kljuc = `sandbox:${kljuc}`;
    return this.u(async (tx) => {
      const ubaceno = await tx.query({
        name: 'rezervisi_kljuc',
        text: `INSERT INTO idempotency_keys (organization_id, scope, idem_key, body_hash, receipt_id)
               VALUES ($1, 'core', $2, $3, $4)
               ON CONFLICT (organization_id, scope, idem_key) DO NOTHING
               RETURNING id`,
        values: [this.organizationId, kljuc, hesTela, zapisId],
      });
      if (ubaceno.rowCount === 1) return { nov: true } as const;
      const r = await tx.query<{ body_hash: string; receipt_id: string }>(
        `SELECT body_hash, receipt_id FROM idempotency_keys WHERE scope = 'core' AND idem_key = $1`,
        [kljuc],
      );
      const red = r.rows[0];
      if (!red) throw new FiskalnaGreska('KONFLIKT_VERZIJE', 'Ključ je nestao tokom rezervacije.', { kljuc });
      return { nov: false, zapisId: red.receipt_id, hesTela: red.body_hash } as const;
    });
  }

  /** Zapis i njegove stavke žurnala u jednoj naredbi (jedan odlazak do baze, ista transakcija). */
  async sacuvaj(z: ZapisRacuna, tok: ZapisToka[] = []): Promise<void> {
    const payload = JSON.stringify(kodiraj(z));
    const rezultat = z.rezultat;
    try {
      await this.u(async (tx) => {
        if (z.verzija === 1) {
          if (z.stanje === 'RECEIVED' && z.transakcija === 'Refund' && z.vrsta !== 'Copy') await this.proveriRefundaciju(tx, z);
          const r = await tx.query<{ public_id: string }>({
            name: 'novi_zapis',
            text: `WITH r AS (
                     INSERT INTO receipts (id, organization_id, idem_key, request_id, state, invoice_type, transaction_type, store, channel,
                       location, order_ref, cashier, provider, signing, fiscal_place_id, pfr_number, total_para, original_id, chain_id,
                       attempts, next_attempt_at, issued_at, version, payload, created_at, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25,$26)
                     RETURNING organization_id, public_id
                   ), t AS (
                     INSERT INTO receipt_events (organization_id, receipt_id, at, event, from_state, to_state, detail)
                     SELECT r.organization_id, t.z, t.at, t.e, t.f, t.t, t.d FROM r,
                       jsonb_to_recordset($27::jsonb) AS t(z text, at timestamptz, e text, f text, t text, d text)
                   )
                   SELECT public_id FROM r`,
            values: [
              z.id, this.organizationId, z.kljuc, z.requestId, z.stanje, z.vrsta, z.transakcija, z.prodavnica, z.kanal,
              z.lokacija ?? null, z.porudzbina, z.kasir, z.provajder, z.potpis ?? null, z.fiskalnoMestoId ?? null,
              rezultat?.pfrBroj ?? null, rezultat?.ukupno ?? z.ukupno ?? null, z.originalId ?? null, z.lanacId ?? null,
              z.pokusaji, z.sledeciPokusaj ?? null, rezultat?.sdcDateTime ?? null, z.verzija, payload, z.kreiran, z.azuriran,
              stavkeZurnala(tok),
            ],
          });
          this.zapamtiJavni(z.id, r.rows[0]?.public_id);
          return;
        }
        const r = await tx.query({
          name: 'izmeni_zapis',
          text: `WITH r AS (
                   UPDATE receipts SET state = $3, invoice_type = $4, transaction_type = $5, signing = $6, fiscal_place_id = $7,
                     pfr_number = $8, total_para = $9, original_id = $10, chain_id = $11, attempts = $12, next_attempt_at = $13,
                     issued_at = $14, version = $15, payload = $16::jsonb, updated_at = $17, request_id = $18
                   WHERE id = $1 AND version = $2
                   RETURNING organization_id
                 ), t AS (
                   INSERT INTO receipt_events (organization_id, receipt_id, at, event, from_state, to_state, detail)
                   SELECT r.organization_id, t.z, t.at, t.e, t.f, t.t, t.d FROM r,
                     jsonb_to_recordset($19::jsonb) AS t(z text, at timestamptz, e text, f text, t text, d text)
                 )
                 SELECT 1 FROM r`,
          values: [
            z.id, z.verzija - 1, z.stanje, z.vrsta, z.transakcija, z.potpis ?? null, z.fiskalnoMestoId ?? null,
            rezultat?.pfrBroj ?? null, rezultat?.ukupno ?? z.ukupno ?? null, z.originalId ?? null, z.lanacId ?? null,
            z.pokusaji, z.sledeciPokusaj ?? null, rezultat?.sdcDateTime ?? null, z.verzija, payload, z.azuriran,
            z.requestId, stavkeZurnala(tok),
          ],
        });
        if (r.rowCount !== 1) {
          throw new FiskalnaGreska('KONFLIKT_VERZIJE', `Zapis ${z.id}: verzija ${z.verzija} nema prethodnu verziju u bazi.`);
        }
      });
    } catch (e) {
      const g = greska(e);
      if (g.code === ES_NEPROMENLJIV) throw new FiskalnaGreska('NEPROMENLJIV_ZAPIS', `Zapis ${z.id} već ima PFR broj.`);
      if (g.code === ES_IDENTITET) throw new FiskalnaGreska('NEPROMENLJIV_ZAPIS', `Zapis ${z.id}: identitet se ne menja.`);
      // Isti zapis upisan dvaput pada na jednom od dva jedinstvena ključa (redosled provere bira baza).
      if (g.code === '23505' && (g.constraint === 'receipts_pkey' || g.constraint === 'receipts_organization_id_idem_key_key')) {
        throw new FiskalnaGreska('KONFLIKT_VERZIJE', `Zapis ${z.id} već postoji.`);
      }
      throw e;
    }
  }

  /** Zaključava (organizacija, predmet) do kraja transakcije. */
  private async zakljucaj(tx: Tx, predmet: string): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${this.organizationId}:${predmet}`]);
  }

  /**
   * Poslednja provera pre upisa nove refundacije, nezavisna od brava u memoriji procesa: nema druge nerazrešene
   * refundacije istog originala (ili povraćaja istog lanca), a zbir količina ne prelazi original.
   */
  private async proveriRefundaciju(tx: Tx, z: ZapisRacuna): Promise<void> {
    const odLanca = z.ulogaULancu === 'zatvaranje' || z.ulogaULancu === 'povracaj';
    const predmet = z.originalId ?? (odLanca ? z.lanacId : undefined);
    if (predmet === undefined) return;
    await this.zakljucaj(tx, z.originalId !== undefined ? `original:${predmet}` : `lanac:${predmet}`);

    // Isti id se preskače: dupli upis istog zapisa pada na jedinstvenom ključu (KONFLIKT_VERZIJE).
    const filter =
      z.originalId !== undefined
        ? // Duplikat refundacije ne troši količinu originala (kao u jezgru).
          `original_id = $1 AND transaction_type = 'Refund' AND invoice_type <> 'Copy' AND payload->>'duplikatOd' IS NULL`
        : `chain_id = $1 AND payload->>'ulogaULancu' IN ('zatvaranje', 'povracaj')`;
    const r = await tx.query<{ payload: unknown }>(
      `SELECT payload FROM receipts WHERE ${filter} AND state NOT IN ('REJECTED', 'OTKAZAN') AND id <> $2 AND ${uOkruzenju(3)}`,
      [predmet, z.id, this.okruzenje ?? null],
    );
    const ostale = r.rows.map((x) => dekodiraj<ZapisRacuna>(x.payload));
    const nerazresena = ostale.find((x) => x.stanje !== 'FISCALIZED' && !(x.stanje === 'ZA_PREGLED' && x.pokusaji === 0));
    if (nerazresena) {
      throw new FiskalnaGreska('NEDOZVOLJENA_RADNJA', 'Prethodna refundacija nije završena.', { zapisId: nerazresena.id, stanje: nerazresena.stanje });
    }
    if (z.originalId === undefined) return;

    const o = await tx.query<{ payload: unknown }>('SELECT payload FROM receipts WHERE id = $1', [z.originalId]);
    const original = o.rows[0] ? dekodiraj<ZapisRacuna>(o.rows[0].payload).pripremljen : undefined;
    const zbir = new Map<number, number>();
    for (const x of [...ostale, z]) for (const s of x.refundiraneStavke ?? []) zbir.set(s.stavka, (zbir.get(s.stavka) ?? 0) + s.kolicina);
    for (const [stavka, kolicina] of zbir) {
      if (kolicina > (original?.stavke[stavka]?.kolicina ?? 0)) {
        throw new FiskalnaGreska('KOLICINA_PREKO_ORIGINALA', 'Traženo je više nego što je ostalo za refundaciju.', { stavka });
      }
    }
  }

  private async citaj(sql: string, parametri: unknown[], ime?: string): Promise<ZapisRacuna[]> {
    const r = await this.u((tx) => tx.query<{ payload: unknown; public_id?: string; id?: string }>({ ...(ime ? { name: ime } : {}), text: sql, values: parametri }));
    return r.rows.map((x) => {
      if (x.id !== undefined) this.zapamtiJavni(x.id, x.public_id);
      return dekodiraj<ZapisRacuna>(x.payload);
    });
  }

  private zapamtiJavni(id: string, javni: string | undefined): void {
    if (javni === undefined) return;
    if (this.javni.size >= 1_000) this.javni.clear();
    this.javni.set(id, javni);
  }

  /** Javni identifikator (UUID sa servera) za id-jeve zapisa jezgra. Ne menja se, pa se viđeni ne pitaju ponovo. */
  async javniIdovi(ids: string[]): Promise<Map<string, string>> {
    const nepoznati = ids.filter((id) => !this.javni.has(id));
    if (nepoznati.length) {
      const r = await this.u((tx) => tx.query<{ id: string; public_id: string }>('SELECT id, public_id FROM receipts WHERE id = ANY($1::text[])', [nepoznati]));
      for (const x of r.rows) this.zapamtiJavni(x.id, x.public_id);
    }
    return new Map(ids.flatMap((id) => (this.javni.has(id) ? [[id, this.javni.get(id)!] as const] : [])));
  }

  /** `javniId` mora biti uuid. */
  async poJavnom(javniId: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload, id, public_id FROM receipts WHERE public_id = $1', [javniId], 'po_javnom'))[0];
  }

  /** `javniId` mora biti uuid. */
  async idZaJavni(javniId: string): Promise<string | undefined> {
    return (await this.poJavnom(javniId))?.id;
  }

  async procitaj(id: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload, id, public_id FROM receipts WHERE id = $1', [id], 'po_id'))[0];
  }

  async poKljucu(kljuc: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload, id, public_id FROM receipts WHERE idem_key = $1', [kljuc], 'po_kljucu'))[0];
  }

  /** Zapis po RequestId-u bilo kog pokušaja slanja. */
  async poRequestId(requestId: string): Promise<ZapisRacuna | undefined> {
    return (
      await this.citaj('SELECT payload FROM receipts WHERE request_id = $1 OR attempt_request_ids @> to_jsonb($1::text)', [requestId])
    )[0];
  }

  /** FISCALIZED zapisi bez stavke `dovrsen` (tabelu održavaju okidači iz migracije 0006). */
  nedovrseni(): Promise<ZapisRacuna[]> {
    return this.citaj(
      `SELECT r.payload FROM receipt_finalization f
         JOIN receipts r ON r.organization_id = f.organization_id AND r.id = f.receipt_id
        WHERE f.finished_at IS NULL AND ${uOkruzenju(1, 'r.store')} ORDER BY r.updated_at, r.id`,
      [this.okruzenje ?? null],
    );
  }

  poPorudzbini(porudzbina: string): Promise<ZapisRacuna[]> {
    return this.citaj(`SELECT payload FROM receipts WHERE order_ref = $1 AND ${uOkruzenju(2)} ORDER BY created_at, id`, [porudzbina, this.okruzenje ?? null]);
  }

  /**
   * Dospele naknadne provere kod PU; uslov je isti kao u `esir_orgs_with_work`. Kandidati su samo nezavršeni
   * redovi `late_check_pending` (migracija 0010), pa se ne prolazi kroz celu istoriju.
   */
  zaNaknadnuProveru(sad: Date): Promise<ZapisRacuna[]> {
    return this.citaj(
      `SELECT r.payload FROM late_check_pending p
         JOIN receipts r ON r.organization_id = p.organization_id AND r.id = p.receipt_id
        WHERE p.done_at IS NULL AND p.resolved_at <= $1::timestamptz - interval '15 minutes'
          AND esir_late_check_candidate(r.state, r.attempts, r.payload) AND esir_late_check_due(r.organization_id, r.id, r.updated_at, $1)
          AND ${uOkruzenju(2, 'r.store')}
        ORDER BY r.updated_at, r.id`,
      [sad, this.okruzenje ?? null],
    );
  }

  /** Samo potpisnik, brojač, vreme i id (indeks `receipts_issued_idx`); ceo zapis sa žurnalom se ne prenosi. */
  async brojaciOd(od: Date): Promise<BrojacRacuna[]> {
    const r = await this.u((tx) =>
      tx.query<{ id: string; potpisnik: string; brojac: string; issued_at: Date }>(
        `SELECT id, COALESCE(payload->'rezultat'->>'requestedBy', payload->'rezultat'->>'signedBy') AS potpisnik,
                payload->'rezultat'->>'totalCounter' AS brojac, issued_at
           FROM receipts
          WHERE organization_id = $1 AND state = 'FISCALIZED' AND issued_at >= $2 AND provider = 'emost'
            AND payload->'rezultat'->>'totalCounter' IS NOT NULL
            AND COALESCE(payload->'rezultat'->>'requestedBy', payload->'rezultat'->>'signedBy') IS NOT NULL
            AND ${uOkruzenju(3)}`,
        [this.organizationId, od, this.okruzenje ?? null],
      ),
    );
    return r.rows.map((x) => ({ zapisId: x.id, potpisnik: x.potpisnik, totalCounter: Number(x.brojac), vreme: x.issued_at }));
  }

  async poPfrBroju(pfrBroj: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload FROM receipts WHERE pfr_number = $1', [pfrBroj]))[0];
  }

  poOriginalu(originalId: string): Promise<ZapisRacuna[]> {
    return this.citaj('SELECT payload FROM receipts WHERE original_id = $1 ORDER BY created_at, id', [originalId]);
  }

  poLancu(lanacId: string): Promise<ZapisRacuna[]> {
    return this.citaj(`SELECT payload FROM receipts WHERE chain_id = $1 AND ${uOkruzenju(2)} ORDER BY created_at, id`, [lanacId, this.okruzenje ?? null]);
  }

  uStanju(stanja: StanjeObrade[]): Promise<ZapisRacuna[]> {
    return this.citaj(`SELECT payload FROM receipts WHERE state = ANY($1::text[]) AND ${uOkruzenju(2)} ORDER BY created_at, id`, [stanja, this.okruzenje ?? null]);
  }

  sviZapisi(): Promise<ZapisRacuna[]> {
    return this.citaj(`SELECT payload FROM receipts WHERE ${uOkruzenju(1)} ORDER BY created_at, id`, [this.okruzenje ?? null]);
  }

  /**
   * Lista: najnoviji prvi (`vremeZapisa`, pa id), pravila filtera iz jezgra (`odgovaraFilteru`) prevedena u SQL.
   * Straničenje po ključu (`posle`) ide indeksom `receipts_history_idx`; čita se samo tražena strana.
   */
  async pretrazi(filter: FilterRacuna, stranica: Stranica = { od: 0, broj: 50 }): Promise<RezultatPretrage> {
    const u = uslovFiltera(filter, this.okruzenje);
    const parametri = [...u.parametri];
    const p = (v: unknown): string => `$${parametri.push(v)}`;
    let posle = '';
    if (stranica.posle !== undefined) {
      const [vreme, id] = stranica.posle.split('|');
      if (!vreme || id === undefined || Number.isNaN(Date.parse(vreme))) throw new Error('neispravan kursor liste');
      posle = ` AND (${VREME_ZAPISA}, id COLLATE "C") < (${p(vreme)}::timestamptz, ${p(id)})`;
    }
    const trazeno = Math.min(Math.max(0, stranica.broj), Number.MAX_SAFE_INTEGER - 1);
    // Jedan red više otkriva da li ima sledeće strane.
    const sql = `SELECT payload, id, (${VREME_ZAPISA})::text AS vreme FROM receipts WHERE ${u.uslov}${posle}
                  ORDER BY ${VREME_ZAPISA} DESC, id COLLATE "C" DESC LIMIT ${p(trazeno + 1)} OFFSET ${p(Math.max(0, stranica.od))}`;
    return this.u(async (tx) => {
      const r = await tx.query<{ payload: unknown; id: string; vreme: string }>(sql, parametri);
      const strana = r.rows.slice(0, trazeno);
      const poslednji = strana.at(-1);
      let ukupno = 0;
      if (!stranica.bezUkupno) {
        const n = await tx.query<{ n: string }>(`SELECT count(*) AS n FROM receipts WHERE ${u.uslov}`, u.parametri);
        ukupno = Number(n.rows[0]!.n);
      }
      return {
        zapisi: strana.map((x) => dekodiraj<ZapisRacuna>(x.payload)),
        ukupno,
        ...(poslednji && r.rows.length > trazeno ? { sledeca: `${poslednji.vreme}|${poslednji.id}` } : {}),
      };
    });
  }

  /** Isto što i `zbirRacuna` nad svim pogođenim, sabrano u bazi. */
  async zbir(filter: FilterRacuna): Promise<ZbirRacuna> {
    const u = uslovFiltera(filter, this.okruzenje);
    const uPrometu = `state = 'FISCALIZED' AND invoice_type NOT IN ('Copy', 'Proforma', 'Training')`;
    const r = await this.u((tx) =>
      tx.query<{ broj: string; promet: string; refundacije: string }>(
        `SELECT count(*) AS broj,
                coalesce(sum(total_para) FILTER (WHERE ${uPrometu} AND transaction_type = 'Sale'), 0)::text AS promet,
                coalesce(sum(total_para) FILTER (WHERE ${uPrometu} AND transaction_type <> 'Sale'), 0)::text AS refundacije
           FROM receipts WHERE ${u.uslov}`,
        u.parametri,
      ),
    );
    const x = r.rows[0]!;
    return { broj: Number(x.broj), promet: izBigInt(BigInt(x.promet)), refundacije: izBigInt(BigInt(x.refundacije)) };
  }

  async dodajTok(t: ZapisToka): Promise<void> {
    await this.u((tx) =>
      tx.query({
        name: 'stavka_zurnala',
        text: `INSERT INTO receipt_events (organization_id, receipt_id, at, event, from_state, to_state, detail)
               VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        values: [this.organizationId, t.zapisId, t.vreme, t.dogadjaj, t.izStanja ?? null, t.uStanje ?? null, t.detalj ?? null],
      }),
    );
  }

  /** Jedinstvenost daje indeks (`receipt_events_gap_uq`), pa važi i među procesima. */
  async dodajTokJednom(t: ZapisToka): Promise<boolean> {
    const r = await this.u((tx) =>
      tx.query(
        `INSERT INTO receipt_events (organization_id, receipt_id, at, event, detail) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING`,
        [this.organizationId, t.zapisId, t.vreme, t.dogadjaj, t.detalj ?? null],
      ),
    );
    return r.rowCount === 1;
  }

  async tok(zapisId: string): Promise<ZapisToka[]> {
    const r = await this.u((tx) =>
      tx.query<{ at: Date; event: string; from_state: StanjeObrade | null; to_state: StanjeObrade | null; detail: string | null }>(
        'SELECT at, event, from_state, to_state, detail FROM receipt_events WHERE receipt_id = $1 ORDER BY id',
        [zapisId],
      ),
    );
    return r.rows.map((x) => {
      const t: ZapisToka = { zapisId, vreme: x.at, dogadjaj: x.event };
      if (x.from_state) t.izStanja = x.from_state;
      if (x.to_state) t.uStanje = x.to_state;
      if (x.detail !== null) t.detalj = x.detail;
      return t;
    });
  }

  /** Stope pročitane zajedno sa prodajnim mestima (jedan upit manje po računu). */
  unesiStope(mestoId: string, payload: unknown): void {
    this.kesStopa.set(mestoId, dekodiraj<PoreskeStope>(payload));
  }

  async stope(mestoId: string): Promise<PoreskeStope | undefined> {
    const poznate = this.kesStopa.get(mestoId);
    if (poznate) return poznate;
    const r = await this.u((tx) => tx.query<{ payload: unknown }>('SELECT payload FROM tax_rate_snapshots WHERE fiscal_place_id = $1', [mestoId]));
    const red = r.rows[0];
    return red ? dekodiraj<PoreskeStope>(red.payload) : undefined;
  }

  async sacuvajStope(mestoId: string, s: PoreskeStope): Promise<void> {
    this.kesStopa.delete(mestoId);
    await this.u((tx) =>
      tx.query(
        `INSERT INTO tax_rate_snapshots (organization_id, fiscal_place_id, payload, fetched_at) VALUES ($1, $2, $3::jsonb, $4)
         ON CONFLICT (organization_id, fiscal_place_id) DO UPDATE SET payload = EXCLUDED.payload, fetched_at = EXCLUDED.fetched_at`,
        [this.organizationId, mestoId, JSON.stringify(kodiraj(s)), s.preuzeto],
      ),
    );
  }

  private async lanci(sql: string, parametri: unknown[]): Promise<AvansniLanac[]> {
    const r = await this.u((tx) => tx.query<{ payload: unknown }>(sql, parametri));
    return r.rows.map((x) => dekodiraj<AvansniLanac>(x.payload));
  }

  async lanac(id: string): Promise<AvansniLanac | undefined> {
    return (await this.lanci('SELECT payload FROM advance_chains WHERE id = $1 AND ($2::text IS NULL OR environment = $2)', [id, this.okruzenje ?? null]))[0];
  }

  async lanacPorudzbine(porudzbina: string): Promise<AvansniLanac | undefined> {
    return (
      await this.lanci('SELECT payload FROM advance_chains WHERE order_ref = $1 AND ($2::text IS NULL OR environment = $2)', [porudzbina, this.okruzenje ?? null])
    )[0];
  }

  /** Pod lock-om po lancu: dokument koji je drugi proces u međuvremenu dodao se ne gubi (dokumenti se samo dodaju). */
  async sacuvajLanac(l: AvansniLanac): Promise<void> {
    await this.u(async (tx) => {
      await this.zakljucaj(tx, `lanac:${l.id}`);
      // Okruženje lanca je okruženje njegovog fiskalnog mesta.
      const m = await tx.query<{ environment: OkruzenjeMesta }>('SELECT environment FROM sales_points WHERE id::text = $1', [l.fiskalnoMestoId]);
      const okruzenje = m.rows[0]?.environment ?? this.okruzenje ?? 'production';
      const r = await tx.query<{ payload: unknown }>('SELECT payload FROM advance_chains WHERE id = $1 AND environment = $2', [l.id, okruzenje]);
      const stari = r.rows[0] ? dekodiraj<AvansniLanac>(r.rows[0].payload).dokumenti : [];
      const kljuc = (d: AvansniLanac['dokumenti'][number]): string => d.zapisId ?? d.pfrBroj;
      const novi = new Set(l.dokumenti.map(kljuc));
      const izostali = stari.filter((d) => !novi.has(kljuc(d)));
      const lanac = izostali.length ? { ...l, dokumenti: [...l.dokumenti, ...izostali].sort((a, b) => a.vreme.getTime() - b.vreme.getTime()) } : l;
      await tx.query(
        `INSERT INTO advance_chains (organization_id, id, order_ref, payload, environment) VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (organization_id, environment, id) DO UPDATE SET order_ref = EXCLUDED.order_ref, payload = EXCLUDED.payload, updated_at = now()`,
        [this.organizationId, l.id, l.porudzbina, JSON.stringify(kodiraj(lanac)), okruzenje],
      );
    });
  }

  async obrisiLanac(id: string): Promise<void> {
    await this.u((tx) => tx.query('DELETE FROM advance_chains WHERE id = $1 AND ($2::text IS NULL OR environment = $2)', [id, this.okruzenje ?? null]));
  }

  sviLanci(): Promise<AvansniLanac[]> {
    return this.lanci('SELECT payload FROM advance_chains WHERE ($1::text IS NULL OR environment = $1) ORDER BY id', [this.okruzenje ?? null]);
  }
}
