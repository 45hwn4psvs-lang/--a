import { describe, expect, it } from 'vitest';
import { VpfrConnector } from '../src/pfr/vpfr-connector.js';
import { LpfrConnector } from '../src/pfr/lpfr-connector.js';
import { requestIdIzKljuca } from '../src/pfr/request-id.js';
import { klasifikujOdgovor } from '../src/pfr/klasifikacija.js';
import { teloRacuna } from '../src/pfr/taxcore-polja.js';
import { HttpGreska } from '../src/portovi/http.js';
import { LazniHttp, MemorijskeTajne, MemorijskiLog, json } from '../src/testing.js';
import { sastaviRacun } from '../src/racun/sastavljanje.js';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { emostMesto } from './fiksture.js';
import { STOPE, TABELE, zahtev } from './fiksture/racun.js';
import { LOZINKA, PAK, PFX, ZURNAL, ODGOVOR_STATUS, odgovorIzdat } from './fiksture/pfr.js';

const mesto = emostMesto({ okruzenje: 'produkcija' });
function okruzenje() {
  const http = new LazniHttp();
  const log = new MemorijskiLog();
  const tajne = new MemorijskeTajne().postavi(mesto.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
  const c = new VpfrConnector({ mesto, http, tajne, log, sad: () => new Date('2026-12-12T13:30:00Z') });
  return { http, log, c };
}
function racun() {
  const r = sastaviRacun(zahtev(), mesto, STOPE, TABELE, { vrsta: 'Normal', transakcija: 'Sale' });
  if (!r.ok) throw new Error('fikstura');
  return r.racun;
}

describe('RequestId', () => {
  it('stabilan, samo cifre, najviše 32', () => {
    const a = requestIdIzKljuca('ORD-1012:prodaja');
    expect(a).toMatch(/^\d{1,32}$/);
    expect(requestIdIzKljuca('ORD-1012:prodaja')).toBe(a);
    expect(requestIdIzKljuca('ORD-1012:refundacija')).not.toBe(a);
  });
});

describe('telo zahteva', () => {
  it('snimak tela prometa', () => {
    expect(teloRacuna(racun())).toMatchSnapshot();
  });

  it('ESIR broj ide u invoiceNumber samo kad je zadat', () => {
    expect(teloRacuna(racun(), '80/2.0.0').invoiceNumber).toBe('80/2.0.0');
    expect(teloRacuna(racun())).not.toHaveProperty('invoiceNumber');
  });

  it('refundacija nosi referencu i kupca', () => {
    const r = sastaviRacun(zahtev({ kupac: { buyerId: '20:AB12345' } }), mesto, STOPE, TABELE, {
      vrsta: 'Normal', transakcija: 'Refund', referenca: { pfrBroj: 'AB12CD34-AB12CD34-1043', vreme: new Date('2026-12-12T13:32:07Z') },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = teloRacuna(r.racun);
    expect(t).toMatchObject({ transactionType: 'Refund', buyerId: '20:AB12345', referentDocumentNumber: 'AB12CD34-AB12CD34-1043', referentDocumentDT: '2026-12-12T14:32:07.000+01:00' });
  });
});

describe('VpfrConnector', () => {
  it('izdat: parsira odgovor, žurnal sa CRLF netaknut, mTLS i PAK iz tajni', async () => {
    const { http, c } = okruzenje();
    http.dodaj(() => json(200, odgovorIzdat()));
    const r = await c.createInvoice(racun(), '123');
    expect(r.klasa).toBe('IZDAT');
    if (r.klasa !== 'IZDAT') return;
    expect(r.rezultat.journal).toBe(ZURNAL);
    expect(r.rezultat.pfrBroj).toBe('AB12CD34-AB12CD34-1043');
    expect(r.rezultat.ukupno).toBe(3020000);
    const z = http.zahtevi[0]!;
    expect(z.url).toBe('https://vpfr.test.invalid/api/v3/invoices');
    expect(z.zaglavlja.RequestId).toBe('123');
    expect(z.tls).toEqual({ pfx: PFX, lozinka: LOZINKA });
  });

  it.each([
    [400, 'ODBIJEN'], [422, 'ODBIJEN'], [401, 'SERTIFIKAT'], [403, 'SERTIFIKAT'],
    [409, 'ISHOD_NEPOZNAT'], [429, 'PRIVREMENO'], [503, 'ISHOD_NEPOZNAT'], [500, 'ISHOD_NEPOZNAT'], [502, 'ISHOD_NEPOZNAT'],
  ])('HTTP %i → %s', async (status, klasa) => {
    const { http, c } = okruzenje();
    http.dodaj(() => json(status, { modelState: [{ property: 'items', errors: ['2805'] }] }));
    const r = await c.createInvoice(racun(), '1');
    expect(r.klasa).toBe(klasa);
    if (klasa === 'ODBIJEN' && r.klasa === 'ODBIJEN') expect(r.greske).toEqual([{ polje: 'items', kod: '2805' }]);
  });

  it('greške transporta', async () => {
    const slucajevi: [HttpGreska, string][] = [
      [new HttpGreska('pre_slanja', 'mreza', 'ECONNREFUSED'), 'NIJE_POSLATO'],
      [new HttpGreska('posle_slanja', 'timeout', 'timeout'), 'ISHOD_NEPOZNAT'],
      [new HttpGreska('posle_slanja', 'mreza', 'reset'), 'ISHOD_NEPOZNAT'],
      [new HttpGreska('pre_slanja', 'tls', 'certificate expired'), 'SERTIFIKAT'],
      [new HttpGreska('posle_slanja', 'tls', 'bad record mac'), 'ISHOD_NEPOZNAT'],
    ];
    for (const [g, klasa] of slucajevi) {
      const { http, c } = okruzenje();
      http.dodaj(() => g);
      expect((await c.createInvoice(racun(), '1')).klasa).toBe(klasa);
    }
  });

  it('200 sa nečitljivim telom → ishod nepoznat', async () => {
    const { http, c } = okruzenje();
    http.dodaj(() => json(200, '{ne json'));
    expect((await c.createInvoice(racun(), '1')).klasa).toBe('ISHOD_NEPOZNAT');
    http.dodaj(() => json(200, { invoiceNumber: 'X' }));
    expect((await c.createInvoice(racun(), '1')).klasa).toBe('ISHOD_NEPOZNAT');
  });

  it('provera: nađen / ne postoji / nejasno', async () => {
    const { http, c } = okruzenje();
    http.dodaj(() => json(200, odgovorIzdat()), () => json(404, {}), () => json(500, {}), () => new HttpGreska('posle_slanja', 'timeout', 't'));
    expect((await c.getInvoice('1')).klasa).toBe('NADJEN');
    expect((await c.getInvoice('1')).klasa).toBe('NEJASNO'); // 404: pogrešna ruta ili proxy
    expect((await c.getInvoice('1')).klasa).toBe('NEJASNO');
    expect((await c.getInvoice('1')).klasa).toBe('NEJASNO');
  });

  it('provera: sandbox vraća 200 + null za nepoznat RequestId; prazno telo nije dokaz', async () => {
    const { http, c } = okruzenje();
    http.dodaj(() => json(200, null), () => json(200, ''), () => json(200, {}));
    expect((await c.getInvoice('1')).klasa).toBe('NE_POSTOJI');
    expect((await c.getInvoice('1')).klasa).toBe('NEJASNO');
    expect((await c.getInvoice('1')).klasa).toBe('NEJASNO');
  });

  it('status: stope iz PFR-a', async () => {
    const { http, c } = okruzenje();
    http.dodaj(() => json(200, ODGOVOR_STATUS));
    const s = await c.status();
    expect(s.stope.stope.map((x) => [x.oznaka, x.stopa])).toEqual([['Ђ', 2000], ['Е', 1000], ['А', 0]]);
    expect(s.kodovi).toEqual(['0000']);
  });

  it('lozinka i PAK se ne pojavljuju u logu', async () => {
    const { http, log, c } = okruzenje();
    http.dodaj(() => json(200, odgovorIzdat()), () => json(500, {}), () => new HttpGreska('posle_slanja', 'timeout', 't'));
    await c.createInvoice(racun(), '1');
    await c.createInvoice(racun(), '2');
    await c.createInvoice(racun(), '3');
    const tekst = log.kaoTekst();
    expect(tekst).not.toContain(LOZINKA);
    expect(tekst).not.toContain(PAK);
  });

  it('klasifikacija 2xx', () => {
    expect(klasifikujOdgovor({ status: 201, zaglavlja: {}, telo: '' })).toBe('IZDAT');
  });
});

describe('LpfrConnector', () => {
  it('svaka metoda baca LPFR_USKORO', async () => {
    const c = new LpfrConnector();
    await expect(c.status()).rejects.toSatisfy((e: unknown) => jeFiskalnaGreska(e, 'LPFR_USKORO'));
    await expect(c.createInvoice()).rejects.toSatisfy((e: unknown) => jeFiskalnaGreska(e, 'LPFR_USKORO'));
  });
});
