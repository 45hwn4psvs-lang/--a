import {
  FiskalnaGreska,
  odgovaraFilteru,
  type AvansniLanac,
  type FilterRacuna,
  type PoreskeStope,
  type Rezervacija,
  type RezultatPretrage,
  type Skladiste,
  type StanjeObrade,
  type Stranica,
  type ZapisRacuna,
  type ZapisToka,
} from '@e-most/fiskalno-jezgro';
import type { Db, Tx } from '../db/db.js';
import { dekodiraj, kodiraj } from './codec.js';

interface PgGreska {
  code?: string;
  constraint?: string;
}

const greska = (e: unknown): PgGreska => (e && typeof e === 'object' ? (e as PgGreska) : {});

/** Šifre okidača iz migracije 0003. */
const ES_NEPROMENLJIV = 'ES001';
const ES_IDENTITET = 'ES002';

const vremeZapisa = (z: ZapisRacuna): number => (z.rezultat?.sdcDateTime ?? z.kreiran).getTime();

/**
 * Skladište jezgra nad PostgreSQL-om, za jednu organizaciju. Svaka metoda je jedna transakcija sa
 * `SET LOCAL app.organization_id`, pa i pogrešan upit ne može da vidi ni da upiše tuđi red (RLS).
 *
 * - `rezervisiKljuc`: atomično preko jedinstvenog ključa (organizacija, scope 'core', ključ).
 * - `sacuvaj`: prva verzija je INSERT, svaka sledeća UPDATE ... WHERE version = prethodna (inače KONFLIKT_VERZIJE).
 *   Izdat račun (sa PFR brojem) baza ne dozvoljava da se menja: okidač ES001 postaje NEPROMENLJIV_ZAPIS.
 */
export class PgSkladiste implements Skladiste {
  constructor(
    private readonly db: Db,
    readonly organizationId: string,
  ) {}

  private u<T>(posao: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.uOrganizaciji(this.organizationId, posao);
  }

  async rezervisiKljuc(kljuc: string, hesTela: string, zapisId: string): Promise<Rezervacija> {
    return this.u(async (tx) => {
      const ubaceno = await tx.query(
        `INSERT INTO idempotency_keys (organization_id, scope, idem_key, body_hash, receipt_id)
         VALUES ($1, 'core', $2, $3, $4)
         ON CONFLICT (organization_id, scope, idem_key) DO NOTHING
         RETURNING id`,
        [this.organizationId, kljuc, hesTela, zapisId],
      );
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

  async sacuvaj(z: ZapisRacuna): Promise<void> {
    const payload = JSON.stringify(kodiraj(z));
    const rezultat = z.rezultat;
    try {
      await this.u(async (tx) => {
        if (z.verzija === 1) {
          await tx.query(
            `INSERT INTO receipts (id, organization_id, idem_key, request_id, state, invoice_type, transaction_type, store, channel,
               location, order_ref, cashier, provider, signing, fiscal_place_id, pfr_number, total_para, original_id, chain_id,
               attempts, next_attempt_at, issued_at, version, payload, created_at, updated_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24::jsonb,$25,$26)`,
            [
              z.id, this.organizationId, z.kljuc, z.requestId, z.stanje, z.vrsta, z.transakcija, z.prodavnica, z.kanal,
              z.lokacija ?? null, z.porudzbina, z.kasir, z.provajder, z.potpis ?? null, z.fiskalnoMestoId ?? null,
              rezultat?.pfrBroj ?? null, rezultat?.ukupno ?? z.ukupno ?? null, z.originalId ?? null, z.lanacId ?? null,
              z.pokusaji, z.sledeciPokusaj ?? null, rezultat?.sdcDateTime ?? null, z.verzija, payload, z.kreiran, z.azuriran,
            ],
          );
          return;
        }
        const r = await tx.query(
          `UPDATE receipts SET state = $3, invoice_type = $4, transaction_type = $5, signing = $6, fiscal_place_id = $7,
             pfr_number = $8, total_para = $9, original_id = $10, chain_id = $11, attempts = $12, next_attempt_at = $13,
             issued_at = $14, version = $15, payload = $16::jsonb, updated_at = $17
           WHERE id = $1 AND version = $2`,
          [
            z.id, z.verzija - 1, z.stanje, z.vrsta, z.transakcija, z.potpis ?? null, z.fiskalnoMestoId ?? null,
            rezultat?.pfrBroj ?? null, rezultat?.ukupno ?? z.ukupno ?? null, z.originalId ?? null, z.lanacId ?? null,
            z.pokusaji, z.sledeciPokusaj ?? null, rezultat?.sdcDateTime ?? null, z.verzija, payload, z.azuriran,
          ],
        );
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

  private async citaj(sql: string, parametri: unknown[]): Promise<ZapisRacuna[]> {
    const r = await this.u((tx) => tx.query<{ payload: unknown }>(sql, parametri));
    return r.rows.map((x) => dekodiraj<ZapisRacuna>(x.payload));
  }

  /** Javni identifikator (UUID sa servera) za id-jeve zapisa jezgra. */
  async javniIdovi(ids: string[]): Promise<Map<string, string>> {
    const r = await this.u((tx) => tx.query<{ id: string; public_id: string }>('SELECT id, public_id FROM receipts WHERE id = ANY($1::text[])', [ids]));
    return new Map(r.rows.map((x) => [x.id, x.public_id]));
  }

  /** `javniId` mora biti uuid. */
  async idZaJavni(javniId: string): Promise<string | undefined> {
    const r = await this.u((tx) => tx.query<{ id: string }>('SELECT id FROM receipts WHERE public_id = $1', [javniId]));
    return r.rows[0]?.id;
  }

  async procitaj(id: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload FROM receipts WHERE id = $1', [id]))[0];
  }

  async poKljucu(kljuc: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload FROM receipts WHERE idem_key = $1', [kljuc]))[0];
  }

  async poPfrBroju(pfrBroj: string): Promise<ZapisRacuna | undefined> {
    return (await this.citaj('SELECT payload FROM receipts WHERE pfr_number = $1', [pfrBroj]))[0];
  }

  poOriginalu(originalId: string): Promise<ZapisRacuna[]> {
    return this.citaj('SELECT payload FROM receipts WHERE original_id = $1 ORDER BY created_at, id', [originalId]);
  }

  poLancu(lanacId: string): Promise<ZapisRacuna[]> {
    return this.citaj('SELECT payload FROM receipts WHERE chain_id = $1 ORDER BY created_at, id', [lanacId]);
  }

  uStanju(stanja: StanjeObrade[]): Promise<ZapisRacuna[]> {
    return this.citaj('SELECT payload FROM receipts WHERE state = ANY($1::text[]) ORDER BY created_at, id', [stanja]);
  }

  sviZapisi(): Promise<ZapisRacuna[]> {
    return this.citaj('SELECT payload FROM receipts ORDER BY created_at, id', []);
  }

  /**
   * Lista: najnoviji prvi. Pravila filtera su ona iz jezgra (`odgovaraFilteru`), primenjena nad redovima ove organizacije.
   * TODO(perf): prevesti filter u SQL kad lista postane ekran sa velikim brojem računa; API faze 1 je ne koristi.
   */
  async pretrazi(filter: FilterRacuna, stranica: Stranica = { od: 0, broj: 50 }): Promise<RezultatPretrage> {
    const svi = (await this.sviZapisi())
      .filter((z) => odgovaraFilteru(z, filter))
      .sort((a, b) => vremeZapisa(b) - vremeZapisa(a) || b.id.localeCompare(a.id));
    return { zapisi: svi.slice(stranica.od, stranica.od + stranica.broj), ukupno: svi.length };
  }

  async dodajTok(t: ZapisToka): Promise<void> {
    await this.u((tx) =>
      tx.query(
        `INSERT INTO receipt_events (organization_id, receipt_id, at, event, from_state, to_state, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [this.organizationId, t.zapisId, t.vreme, t.dogadjaj, t.izStanja ?? null, t.uStanje ?? null, t.detalj ?? null],
      ),
    );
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

  async stope(mestoId: string): Promise<PoreskeStope | undefined> {
    const r = await this.u((tx) => tx.query<{ payload: unknown }>('SELECT payload FROM tax_rate_snapshots WHERE fiscal_place_id = $1', [mestoId]));
    const red = r.rows[0];
    return red ? dekodiraj<PoreskeStope>(red.payload) : undefined;
  }

  async sacuvajStope(mestoId: string, s: PoreskeStope): Promise<void> {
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
    return (await this.lanci('SELECT payload FROM advance_chains WHERE id = $1', [id]))[0];
  }

  async lanacPorudzbine(porudzbina: string): Promise<AvansniLanac | undefined> {
    return (await this.lanci('SELECT payload FROM advance_chains WHERE order_ref = $1', [porudzbina]))[0];
  }

  async sacuvajLanac(l: AvansniLanac): Promise<void> {
    await this.u((tx) =>
      tx.query(
        `INSERT INTO advance_chains (organization_id, id, order_ref, payload) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (organization_id, id) DO UPDATE SET order_ref = EXCLUDED.order_ref, payload = EXCLUDED.payload, updated_at = now()`,
        [this.organizationId, l.id, l.porudzbina, JSON.stringify(kodiraj(l))],
      ),
    );
  }

  async obrisiLanac(id: string): Promise<void> {
    await this.u((tx) => tx.query('DELETE FROM advance_chains WHERE id = $1', [id]));
  }

  sviLanci(): Promise<AvansniLanac[]> {
    return this.lanci('SELECT payload FROM advance_chains ORDER BY id', []);
  }
}
