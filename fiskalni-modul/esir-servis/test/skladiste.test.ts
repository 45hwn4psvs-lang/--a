import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jeFiskalnaGreska, kolicina, para, type Dogadjaj, type PoreskeStope, type ZapisRacuna } from '@e-most/fiskalno-jezgro';
import { Db } from '../src/db/db.js';
import { PgOutbox } from '../src/ports/pg-outbox.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import { APP_URL, napraviTenanta, sirovo, OWNER_URL, type Tenant } from './support/helpers.js';

let db: Db;
let t: Tenant;
let skladiste: PgSkladiste;

beforeAll(async () => {
  db = new Db({ connectionString: APP_URL(), max: 30 });
  t = await napraviTenanta(db, 'skladiste');
  skladiste = new PgSkladiste(db, t.org);
});

afterAll(async () => {
  await db.zatvori();
});

let brojac = 0;
function zapis(p: Partial<ZapisRacuna> = {}): ZapisRacuna {
  brojac++;
  const id = `${Date.now()}${brojac}`.slice(0, 32);
  const sad = new Date('2026-12-25T10:00:00.123Z');
  return {
    id,
    kljuc: `${t.org}:k-${randomUUID()}`,
    hesTela: 'h',
    requestId: id,
    provajder: 'emost',
    vrsta: 'Normal',
    transakcija: 'Sale',
    prodavnica: t.sandboxMesto,
    kanal: 'rucno',
    porudzbina: 'POR-1',
    kasir: 'Jelena',
    stanje: 'RECEIVED',
    razlozi: [],
    pokusaji: 0,
    kreiran: sad,
    azuriran: sad,
    verzija: 1,
    ...p,
  };
}

describe('Skladiste nad PostgreSQL-om', () => {
  it('rezervisiKljuc: 25 istovremenih rezervacija istog ključa, tačno jedna je nova', async () => {
    const kljuc = `${t.org}:rez-${randomUUID()}`;
    const rez = await Promise.all(Array.from({ length: 25 }, (_, i) => skladiste.rezervisiKljuc(kljuc, 'hes-1', `id-${i}`)));
    expect(rez.filter((r) => r.nov)).toHaveLength(1);
    const pobednik = rez.findIndex((r) => r.nov);
    for (const r of rez) {
      if (!r.nov) {
        expect(r.hesTela).toBe('hes-1');
        expect(r.zapisId).toBe(`id-${pobednik}`);
      }
    }
    // drugi hes istog ključa: nije nov, vraća zapamćeni hes (jezgro ga poredi i baca KLJUC_DRUGO_TELO)
    const drugi = await skladiste.rezervisiKljuc(kljuc, 'hes-2', 'id-x');
    expect(drugi).toEqual({ nov: false, zapisId: `id-${pobednik}`, hesTela: 'hes-1' });
  });

  it('sacuvaj: prva verzija je upis, sledeća traži tačno prethodnu verziju', async () => {
    const z = zapis();
    await skladiste.sacuvaj(z);
    expect(await skladiste.procitaj(z.id)).toEqual(z);

    await expect(skladiste.sacuvaj(z)).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')); // v1 ponovo
    await expect(skladiste.sacuvaj({ ...z, verzija: 3 })).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')); // preskočena v2
    await expect(skladiste.sacuvaj(zapis({ verzija: 2 }))).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')); // v2 bez v1

    const v2 = { ...z, stanje: 'SUBMITTING' as const, verzija: 2, pokusaji: 1, azuriran: new Date('2026-12-25T10:00:01Z') };
    await skladiste.sacuvaj(v2);
    expect((await skladiste.procitaj(z.id))?.verzija).toBe(2);
    await expect(skladiste.sacuvaj(v2)).rejects.toSatisfy((e) => jeFiskalnaGreska(e, 'KONFLIKT_VERZIJE')); // zastarela v2
  });

  it('sacuvaj: dva istovremena upisa iste verzije, jedan pobeđuje (provera verzije)', async () => {
    const z = zapis();
    await skladiste.sacuvaj(z);
    const a = skladiste.sacuvaj({ ...z, stanje: 'SUBMITTING', verzija: 2, kasir: 'A' });
    const b = skladiste.sacuvaj({ ...z, stanje: 'SUBMITTING', verzija: 2, kasir: 'B' });
    const ishodi = await Promise.allSettled([a, b]);
    expect(ishodi.filter((i) => i.status === 'fulfilled')).toHaveLength(1);
    const odbijen = ishodi.find((i) => i.status === 'rejected') as PromiseRejectedResult;
    expect(jeFiskalnaGreska(odbijen.reason, 'KONFLIKT_VERZIJE')).toBe(true);
    const sacuvan = await skladiste.procitaj(z.id);
    expect(sacuvan?.verzija).toBe(2);
    expect(['A', 'B']).toContain(sacuvan?.kasir);
  });

  it('datumi, iznosi i ugnježdeni objekti prolaze kroz bazu netaknuti', async () => {
    const vreme = new Date('2026-12-25T11:22:33.456Z');
    const z = zapis({
      sledeciPokusaj: vreme,
      stanje: 'NOT_FISCALIZED',
      zahtev: {
        kljucIdempotentnosti: 'k',
        prodavnica: t.sandboxMesto,
        kanal: 'rucno',
        porudzbina: 'P',
        vremeOdluke: vreme,
        kasir: 'x',
        stavke: [{ naziv: 'Ђ stavka 😀', kolicina: kolicina(1500), cena: para(1099), pimOznaka: 'S20' }],
        placanja: [{ naziv: 'cash', iznos: para(1650) }],
        ocekivaniIznos: para(1650),
      },
      referenca: { pfrBroj: 'AB-1', vreme },
      razlozi: [{ kod: 'ishod_nepoznat', detalj: 'đčćšž "navodnici" \\ \n red' }],
    });
    await skladiste.sacuvaj(z);
    const nazad = await skladiste.procitaj(z.id);
    expect(nazad).toEqual(z);
    expect(nazad?.sledeciPokusaj).toBeInstanceOf(Date);
    expect(nazad?.zahtev?.vremeOdluke).toBeInstanceOf(Date);
    expect(nazad?.referenca?.vreme.getTime()).toBe(vreme.getTime());
  });

  it('pretraga po ključu, stanju, originalu; dnevnik i stope', async () => {
    const original = zapis({ stanje: 'NOT_FISCALIZED' });
    const refund = zapis({ originalId: original.id, transakcija: 'Refund', stanje: 'NOT_FISCALIZED' });
    await skladiste.sacuvaj(original);
    await skladiste.sacuvaj(refund);
    expect((await skladiste.poKljucu(original.kljuc))?.id).toBe(original.id);
    expect(await skladiste.poKljucu('nema')).toBeUndefined();
    expect((await skladiste.poOriginalu(original.id)).map((z) => z.id)).toEqual([refund.id]);
    const cekaju = (await skladiste.uStanju(['NOT_FISCALIZED'])).map((z) => z.id);
    expect(cekaju).toEqual(expect.arrayContaining([original.id, refund.id]));

    await skladiste.dodajTok({ zapisId: original.id, vreme: new Date('2026-12-25T10:00:00Z'), dogadjaj: 'primljen', uStanje: 'RECEIVED' });
    await skladiste.dodajTok({ zapisId: original.id, vreme: new Date('2026-12-25T10:00:01Z'), dogadjaj: 'slanje', izStanja: 'RECEIVED', uStanje: 'SUBMITTING', detalj: 'd' });
    expect(await skladiste.tok(original.id)).toEqual([
      { zapisId: original.id, vreme: new Date('2026-12-25T10:00:00Z'), dogadjaj: 'primljen', uStanje: 'RECEIVED' },
      { zapisId: original.id, vreme: new Date('2026-12-25T10:00:01Z'), dogadjaj: 'slanje', izStanja: 'RECEIVED', uStanje: 'SUBMITTING', detalj: 'd' },
    ]);

    const stope: PoreskeStope = {
      preuzeto: new Date('2026-12-25T09:00:00Z'),
      stope: [{ oznaka: 'Ђ', stopa: 2000, naziv: 'ECAL', kategorija: '0', vaziOd: new Date('2020-01-01T00:00:00Z') }],
    };
    await skladiste.sacuvajStope(t.sandboxMesto, stope);
    await skladiste.sacuvajStope(t.sandboxMesto, stope); // upsert
    expect(await skladiste.stope(t.sandboxMesto)).toEqual(stope);
  });

  it('sacuvaj sa dnevnikom je jedna transakcija', async () => {
    const z = zapis();
    const tok = [{ zapisId: z.id, vreme: z.kreiran, dogadjaj: 'duplikat' }];
    await skladiste.sacuvaj(z, tok);
    expect((await skladiste.tok(z.id)).map((x) => x.dogadjaj)).toEqual(['duplikat']);
    await expect(skladiste.sacuvaj(z, tok)).rejects.toThrow(/KONFLIKT_VERZIJE|već postoji/);
    expect(await skladiste.tok(z.id)).toHaveLength(1);
  });

  it('po porudžbini i kandidati za naknadnu proveru', async () => {
    const sad = new Date('2026-12-25T10:00:00Z');
    const posle = (ms: number) => new Date(sad.getTime() + ms);
    const p = { porudzbina: `POR-${randomUUID()}`, kreiran: sad, azuriran: sad };
    const vise = zapis({ ...p, stanje: 'REJECTED', pokusaji: 2 });
    const posle403 = zapis({ ...p, stanje: 'REJECTED', pokusaji: 1, pokusajiSlanja: [{ broj: 1, requestId: 'r403', pocetak: sad, rokMs: 1, proveriPreNovog: true }] });
    const otkazan = zapis({ ...p, stanje: 'OTKAZAN', pokusaji: 1 });
    const jedan = zapis({ ...p, stanje: 'REJECTED', pokusaji: 1 });
    const duplikat = zapis({ ...p, stanje: 'REJECTED', pokusaji: 2, duplikatOd: vise.id });
    for (const z of [vise, posle403, otkazan, jedan, duplikat]) await skladiste.sacuvaj(z);
    expect((await skladiste.poPorudzbini(p.porudzbina)).map((z) => z.id).sort()).toEqual([vise, posle403, otkazan, jedan, duplikat].map((z) => z.id).sort());
    const kandidati = async (t: Date) => (await skladiste.zaNaknadnuProveru(t)).filter((z) => z.porudzbina === p.porudzbina).map((z) => z.id).sort();
    const ocekivani = [vise, posle403, otkazan].map((z) => z.id).sort();
    expect(await kandidati(posle(14 * 60_000))).toEqual([]);
    expect(await kandidati(posle(15 * 60_000))).toEqual(ocekivani);
    for (const id of ocekivani) await skladiste.dodajTok({ zapisId: id, vreme: posle(15 * 60_000), dogadjaj: 'naknadna_15m' });
    expect(await kandidati(posle(23 * 3_600_000))).toEqual([]);
    expect(await kandidati(posle(24 * 3_600_000))).toEqual(ocekivani);
    for (const id of ocekivani) await skladiste.dodajTok({ zapisId: id, vreme: posle(24 * 3_600_000), dogadjaj: 'naknadna_24h' });
    // Posao nije zatvoren: posle faze od 24 h dospeva jednom dnevno, do stavke `naknadna_zatvorena`.
    expect(await kandidati(posle(47 * 3_600_000))).toEqual([]);
    expect(await kandidati(posle(48 * 3_600_000))).toEqual(ocekivani);
    for (const id of ocekivani) await skladiste.dodajTok({ zapisId: id, vreme: posle(48 * 3_600_000), dogadjaj: 'naknadna_dnevna' });
    expect(await kandidati(posle(71 * 3_600_000))).toEqual([]);
    expect(await kandidati(posle(72 * 3_600_000))).toEqual(ocekivani);
    for (const id of ocekivani) await skladiste.dodajTok({ zapisId: id, vreme: posle(72 * 3_600_000), dogadjaj: 'naknadna_zatvorena' });
    expect(await kandidati(posle(200 * 3_600_000))).toEqual([]);
  });

  it('PFR broj je jedinstven u organizaciji', async () => {
    const rezultat = (broj: string) => ({
      pfrBroj: broj,
      brojac: '1/1ПП',
      sdcDateTime: new Date('2026-12-25T10:00:00Z'),
      ukupno: para(100),
      porezi: [],
      verificationUrl: 'https://x.invalid/v',
      journal: 'j',
    });
    const a = zapis({ stanje: 'FISCALIZED', rezultat: rezultat('PFR-DUP') });
    const b = zapis({ stanje: 'FISCALIZED', rezultat: rezultat('PFR-DUP') });
    await skladiste.sacuvaj(a);
    await expect(skladiste.sacuvaj(b)).rejects.toThrow();
    expect((await skladiste.poPfrBroju('PFR-DUP'))?.id).toBe(a.id);
  });
});

describe('Outbox nad PostgreSQL-om', () => {
  const dogadjaj = (kljuc: string): Dogadjaj => ({
    kljuc,
    vrsta: 'racun.fiskalizovan',
    zapisId: '1',
    porudzbina: 'POR-1',
    pfrBroj: 'AB-1',
    stavke: [{ naziv: 'x', kolicina: kolicina(1000), ukupno: para(100) }],
    razduziZalihe: true,
  });

  it('isti ključ događaja se upisuje jednom, čak i istovremeno', async () => {
    const outbox = new PgOutbox(db, t.org);
    const kljuc = `AB-${randomUUID()}:racun.fiskalizovan`;
    await Promise.all(Array.from({ length: 12 }, () => outbox.objavi(dogadjaj(kljuc))));
    const redovi = await sirovo(OWNER_URL(), t.org, (c) => c.query<{ kind: string; payload: Dogadjaj; processed_at: Date | null }>('SELECT kind, payload, processed_at FROM outbox WHERE event_key = $1', [kljuc]));
    expect(redovi.rows).toHaveLength(1);
    expect(redovi.rows[0]?.kind).toBe('racun.fiskalizovan');
    expect(redovi.rows[0]?.payload.stavke[0]?.ukupno).toBe(100);
    expect(redovi.rows[0]?.processed_at).toBeNull();
  });

  it('isti ključ u drugoj organizaciji je poseban događaj', async () => {
    const drugi = await napraviTenanta(db, 'outbox-druga');
    const kljuc = `AB-${randomUUID()}:racun.fiskalizovan`;
    await new PgOutbox(db, t.org).objavi(dogadjaj(kljuc));
    await new PgOutbox(db, drugi.org).objavi(dogadjaj(kljuc));
    const svi = await sirovo(OWNER_URL(), drugi.org, (c) => c.query('SELECT 1 FROM outbox WHERE event_key = $1', [kljuc]));
    expect(svi.rowCount).toBe(1);
  });
});
