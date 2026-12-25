// Repro za pregled 710c0ad..8d24195 (Opus pregled 7). Testovi PROLAZE kad potvrđuju opisano ponašanje (nalaz).
import { describe, expect, it } from 'vitest';
import type { Dogadjaj } from '../src/portovi/outbox.js';
import { json } from '../src/testing.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { zahtev } from './fiksture/racun.js';
import { okruzenje, pfrPotpisuje } from './fiksture/servis.js';

const KUPAC = { buyerId: '20:AB12345' };

describe('R7-1 oporavak objavljuje prodaju POSLE njene refundacije', () => {
  it('objava prodaje padne (prolazna greška baze), refundacija odmah, oporavak kasnije: redosled u outbox-u je R pa S', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    const pravi = o.outbox.objavi.bind(o.outbox);
    let padniJednom = true;
    o.outbox.objavi = async (d: Dogadjaj) => {
      if (padniJednom && d.vrsta === 'racun.fiskalizovan') {
        padniJednom = false;
        throw new Error('connection reset (outbox insert)');
      }
      return pravi(d);
    };
    const s = await o.servis.izdaj(zahtev());
    // Pozivalac dobija izdat račun (dovrsi ne baca).
    expect(s.stanje).toBe('FISCALIZED');
    expect(o.outbox.dogadjaji).toHaveLength(0);
    // Kupac odmah odustaje: refundacija ne traži da je prodaja „dovršena“.
    const [r] = await o.servis.refundiraj(s.rezultat!.pfrBroj, { kljuc: 'r1', kupac: KUPAC });
    expect(r!.stanje).toBe('FISCALIZED');
    // Oporavak (worker) tek sada objavljuje prodaju.
    const op = await o.servis.oporavi();
    const red = o.outbox.dogadjaji.map((d) => `${d.vrsta}@${d.porudzbina}`);
    console.log('R7-1', { red, dovrseno: op.dovrseno });
    expect(red).toEqual([`refundacija.izvrsena@${s.porudzbina}`, `racun.fiskalizovan@${s.porudzbina}`]);
  });

  it('isto i pad procesa između upisa FISCALIZED i objave (bez greške u logu): ponovljen zahtev ne dovršava', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    const pravi = o.outbox.objavi.bind(o.outbox);
    let pad = true;
    o.outbox.objavi = async (d: Dogadjaj) => {
      if (pad && d.vrsta === 'racun.fiskalizovan') {
        pad = false;
        throw new Error('proces pao');
      }
      return pravi(d);
    };
    const s = await o.servis.izdaj(zahtev());
    // Ponovljen isti zahtev (klijent posle pada) samo vraća izdat zapis; objava ostaje za oporavak.
    const isti = await o.servis.izdaj(zahtev());
    expect(isti.id).toBe(s.id);
    expect(o.outbox.dogadjaji).toHaveLength(0);
    await o.servis.refundiraj(s.rezultat!.pfrBroj, { kljuc: 'r1', kupac: KUPAC });
    await o.servis.obradiNaCekanju(); // dopuniNedovrsene
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['refundacija.izvrsena', 'racun.fiskalizovan']);
  });
});

describe('R7-2 storno.izvrsen pre racun.fiskalizovan (isti mehanizam)', () => {
  it('storno odmah posle neuspele objave prodaje', async () => {
    const o = await okruzenje();
    pfrPotpisuje(o);
    const pravi = o.outbox.objavi.bind(o.outbox);
    let pad = true;
    o.outbox.objavi = async (d: Dogadjaj) => {
      if (pad && d.vrsta === 'racun.fiskalizovan') {
        pad = false;
        throw new Error('pad');
      }
      return pravi(d);
    };
    const s = await o.servis.izdaj(zahtev());
    await o.servis.storno(s.rezultat!.pfrBroj, { kljuc: 'st1', razlog: 'greška' });
    await o.servis.oporavi();
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['storno.izvrsen', 'racun.fiskalizovan']);
  });
});

describe('R7-3 kontrola: bez porudžbine nema ključa redosleda (order_key = event_key)', () => {
  it('racun.greska i racun.fiskalizovan istog računa: porudzbina prazna?', async () => {
    const o = await okruzenje();
    let n = 0;
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(++n === 1 ? 503 : 200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-7' }));
      if (z.url.includes('/invoices/')) return json(200, 'null');
      return json(200, ODGOVOR_STATUS);
    });
    const z = await o.servis.izdaj(zahtev({ porudzbina: '' }));
    console.log('R7-3', { stanje: z.stanje, porudzbina: JSON.stringify(z.porudzbina), dogadjaji: o.outbox.dogadjaji.map((d) => [d.vrsta, d.porudzbina]) });
  });
});
