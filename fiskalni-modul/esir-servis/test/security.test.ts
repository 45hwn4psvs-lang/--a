import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';
import { Db } from '../src/db/db.js';
import { CuvarPfrPort } from '../src/ports/cuvar-pfr-port.js';
import { JsonLogger } from '../src/ports/json-logger.js';
import { ocistiTekst, zapamtiTajnu } from '../src/ports/redakcija.js';
import { proveriWebhook, potpisiWebhook } from '../src/worker/webhook-potpis.js';
import { APP_URL, OWNER_URL, napraviTenanta, sqlstate, type Tenant } from './support/helpers.js';

const SANDBOX = 'https://vsdc.sandbox.suf.purs.gov.rs';
const PRODUKCIJA = 'https://vsdc.suf.purs.gov.rs';

class SnimacPorta implements HttpPort {
  readonly zahtevi: HttpZahtev[] = [];
  uid = 'AB12CD34';
  async posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    this.zahtevi.push(z);
    return { status: 200, zaglavlja: {}, telo: z.url.endsWith('/status') ? JSON.stringify({ uid: this.uid }) : '{}' };
  }
}

const zahtev = (baza: string, putanja = '/api/v3/invoices'): HttpZahtev => ({
  metod: putanja.endsWith('status') ? 'GET' : 'POST',
  url: baza + putanja,
  zaglavlja: { PAC: 'LAZNI-PAK', RequestId: '1' },
  tls: { pfx: new Uint8Array([1]), lozinka: 'x' },
  timeoutMs: 1000,
});

const odbijenPreSlanja = async (p: Promise<unknown>): Promise<void> => {
  await expect(p).rejects.toSatisfy((e) => e instanceof HttpGreska && e.faza === 'pre_slanja');
};

describe('čuvar adrese i identiteta PFR-a', () => {
  const sandbox = (port: HttpPort, jid: string | undefined = 'AB12CD34') => new CuvarPfrPort(port, { okruzenje: 'sandbox', jid }, () => undefined);

  it('sandbox: samo tačan host; PAC ne izlazi ka drugoj adresi', async () => {
    const port = new SnimacPorta();
    for (const url of [PRODUKCIJA, 'https://vsdc.sandbox.suf.purs.gov.rs.napadac.example', 'https://napadac.example', 'https://vsdc.sandbox.suf.purs.gov.rs:8443', 'https://x@vsdc.sandbox.suf.purs.gov.rs', 'http://vsdc.sandbox.suf.purs.gov.rs']) {
      await odbijenPreSlanja(sandbox(port).posalji(zahtev(url)));
    }
    expect(port.zahtevi).toHaveLength(0);
  });

  it('pre prvog računa proverava status().uid, jednom po identitetu', async () => {
    const port = new SnimacPorta();
    const cuvar = sandbox(port);
    await cuvar.posalji(zahtev(SANDBOX));
    await cuvar.posalji(zahtev(SANDBOX));
    expect(port.zahtevi.map((z) => new URL(z.url).pathname)).toEqual(['/api/v3/status', '/api/v3/invoices', '/api/v3/invoices']);
    expect(port.zahtevi[0]?.zaglavlja.RequestId).toBeUndefined();
  });

  it('uid različit od JID-a ili mesto bez JID-a: račun se ne šalje', async () => {
    const port = new SnimacPorta();
    port.uid = 'TUDJI001';
    await odbijenPreSlanja(sandbox(port).posalji(zahtev(SANDBOX)));
    await odbijenPreSlanja(sandbox(port).posalji(zahtev(SANDBOX, '/api/v3/status')));
    await odbijenPreSlanja(new CuvarPfrPort(port, { okruzenje: 'sandbox', jid: undefined }, () => undefined).posalji(zahtev(SANDBOX)));
    expect(port.zahtevi.every((z) => z.url.endsWith('/status'))).toBe(true);
  });

  it('produkcija: host mora biti onaj iz sertifikata i u domenu Poreske uprave', async () => {
    const port = new SnimacPorta();
    const sa = (izSertifikata: string | undefined) => new CuvarPfrPort(port, { okruzenje: 'production', jid: 'AB12CD34' }, () => izSertifikata);
    await odbijenPreSlanja(sa(undefined).posalji(zahtev(PRODUKCIJA)));
    await odbijenPreSlanja(sa(`${PRODUKCIJA}/`).posalji(zahtev('https://drugi.suf.purs.gov.rs')));
    await odbijenPreSlanja(sa('https://napadac.example/').posalji(zahtev('https://napadac.example')));
    await odbijenPreSlanja(sa(`${SANDBOX}/`).posalji(zahtev(SANDBOX)));
    expect(port.zahtevi).toHaveLength(0);
    await expect(sa(`${PRODUKCIJA}/`).posalji(zahtev(PRODUKCIJA))).resolves.toMatchObject({ status: 200 });
  });
});

describe('potpis webhook-a', () => {
  const sad = new Date('2026-12-25T10:00:00Z');
  const za = (sekundi: number) => new Date(sad.getTime() + sekundi * 1000);
  const potpis = potpisiWebhook('tajna', '{"a":1}', sad);

  it('prihvata do 5 minuta odstupanja u oba smera, dalje odbija', () => {
    for (const s of [0, 300, -300]) expect(proveriWebhook('tajna', '{"a":1}', potpis, za(s))).toBe(true);
    for (const s of [301, -301]) expect(proveriWebhook('tajna', '{"a":1}', potpis, za(s))).toBe(false);
  });

  it('odbija izmenjeno telo, vreme, tajnu i neispravno zaglavlje', () => {
    expect(proveriWebhook('tajna', '{"a":2}', potpis, sad)).toBe(false);
    expect(proveriWebhook('druga', '{"a":1}', potpis, sad)).toBe(false);
    expect(proveriWebhook('tajna', '{"a":1}', potpis.replace(/t=\d+/, `t=${sad.getTime() / 1000 + 1}`), sad)).toBe(false);
    expect(proveriWebhook('tajna', '{"a":1}', 'v1=abc', sad)).toBe(false);
  });
});

describe('redakcija tajni', () => {
  it('uklanja poznate vrednosti i prepoznatljive oblike iz teksta i log redova', () => {
    zapamtiTajnu('QX7K2M');
    const kljuc = `test_${'a'.repeat(32)}`;
    const tekst = ocistiTekst(`greška QX7K2M {"PAC":"ABC123","passphrase":"tajna123"} Authorization: Bearer ${kljuc} postgres://u:lozinka9@h/db`);
    for (const t of ['QX7K2M', 'ABC123', 'tajna123', kljuc, 'lozinka9']) expect(tekst).not.toContain(t);

    const redovi: string[] = [];
    new JsonLogger((r) => redovi.push(r)).error('pad QX7K2M', { greska: 'lozinka=Zz99zz99', pac: 'bilo šta' });
    expect(redovi[0]).not.toMatch(/QX7K2M|Zz99zz99|bilo šta/);
  });
});

describe('baza: izolacija identifikatora i zaštita prodajnog mesta', () => {
  let db: Db;
  let a: Tenant;
  let b: Tenant;

  beforeAll(async () => {
    db = new Db({ connectionString: APP_URL(), max: 5 });
    a = await napraviTenanta(db, 'sec-a');
    b = await napraviTenanta(db, 'sec-b');
  });
  afterAll(async () => {
    await db.zatvori();
  });

  it('isti id zapisa u dve organizacije se ne sudara, a javni id je različit UUID', async () => {
    const id = String(Date.now());
    const upisi = (org: string) =>
      db.uOrganizaciji(org, (tx) =>
        tx.query<{ public_id: string }>(
          `INSERT INTO receipts (id, organization_id, idem_key, request_id, state, invoice_type, transaction_type, store, channel,
             order_ref, cashier, provider, version, payload, created_at, updated_at)
           VALUES ($1, $2, 'k', '1', 'RECEIVED', 'Normal', 'Sale', 's', 'pos', 'o', 'c', 'emost', 1, '{}', now(), now())
           RETURNING public_id`,
          [id, org],
        ),
      );
    const [x, y] = [await upisi(a.org), await upisi(b.org)];
    expect(x.rows[0]?.public_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(x.rows[0]?.public_id).not.toBe(y.rows[0]?.public_id);
  });

  it.each(['pfr_url', 'secret_ref', 'environment', 'jid'])('aplikacija ne sme da menja %s prodajnog mesta', async (kolona) => {
    expect(await sqlstate(APP_URL(), a.org, `UPDATE sales_points SET ${kolona} = ${kolona} WHERE id = $1`, [a.sandboxMesto])).toBe('42501');
  });

  it('novo prodajno mesto sa adresom van dozvoljenih se odbija', async () => {
    const ubaci = (okruzenje: string, url: string) =>
      sqlstate(
        OWNER_URL(),
        a.org,
        `INSERT INTO sales_points (organization_id, premises_id, code, name, environment, pfr_url, secret_ref)
         SELECT organization_id, premises_id, 'X9', 'X', $1, $2, 'r' FROM sales_points WHERE id = $3`,
        [okruzenje, url, a.sandboxMesto],
      );
    expect(await ubaci('sandbox', 'https://napadac.example')).toBe('23514');
    expect(await ubaci('sandbox', 'https://vsdc.suf.purs.gov.rs')).toBe('23514');
    expect(await ubaci('production', 'https://vsdc.sandbox.suf.purs.gov.rs')).toBe('23514');
    expect(await ubaci('production', 'https://vsdc.suf.purs.gov.rs.napadac.example')).toBe('23514');
    expect(await ubaci('sandbox', 'https://vsdc.sandbox.suf.purs.gov.rs')).toBe('OK');
  });
});
