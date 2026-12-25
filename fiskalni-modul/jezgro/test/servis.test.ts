import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { statusIzStanja } from '../src/domen/tipovi.js';
import type { ZapisRacuna } from '../src/domen/zapis.js';
import { HttpGreska } from '../src/portovi/http.js';
import { hesTela, kanonskiJson } from '../src/servis/idempotentnost.js';
import { dozvoljenPrelaz, prelaz } from '../src/servis/stanja.js';
import { razduziZalihe } from '../src/servis/zalihe.js';
import { json, MemorijskoSkladiste } from '../src/testing.js';
import { emostMesto, minimaxMesto, pravilo, SVE_OSTALO } from './fiksture.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje } from './fiksture/servis.js';

const MIROVANJE = 120_000;
const izdat = () => json(200, odgovorIzdat());
const nijeStiglo = () => new HttpGreska('pre_slanja', 'mreza', 'ECONNREFUSED');
const timeout = () => new HttpGreska('posle_slanja', 'timeout', 'timeout');

async function ocekujGresku(p: Promise<unknown>, kod: string) {
  try {
    await p;
  } catch (e) {
    expect(jeFiskalnaGreska(e) && e.kod).toBe(kod);
    return;
  }
  throw new Error(`očekivana greška ${kod}`);
}

describe('FiscalService.izdaj', () => {
  it('srećan put: izdat, osnovica iz našeg računa, dnevnik, događaj', async () => {
    const o = await okruzenje();
    o.http.dodaj(izdat);
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('FISCALIZED');
    expect(statusIzStanja(z.stanje)).toBe('izdat');
    expect(z.rezultat?.pfrBroj).toBe('AB12CD34-AB12CD34-1043');
    expect(z.rezultat?.porezi).toEqual([{ oznaka: 'Ђ', stopa: 2000, osnovica: 2516667, porez: 503333 }]);
    expect(z.razlozi).toEqual([]);
    expect(z.fiskalnoMestoId).toBe(MESTO.id);
    expect(z.pokusaji).toBe(1);
    expect(o.pozivi()[0]?.zaglavlja['RequestId']).toBe(z.requestId);
    const tok = (await o.skladiste.tok(z.id)).map((t) => t.dogadjaj);
    expect(tok).toEqual(['primljen', 'pripremljen', 'slanje', 'izdat', 'dovrsen']);
    expect(o.outbox.dogadjaji).toHaveLength(1);
    expect(o.outbox.dogadjaji[0]).toMatchObject({ kljuc: 'AB12CD34-AB12CD34-1043:racun.fiskalizovan', vrsta: 'racun.fiskalizovan', razduziZalihe: true, lokacija: 'salon' });
    expect(o.outbox.dogadjaji[0]?.stavke).toHaveLength(2);
  });

  it('isti ključ dva puta → jedan poziv PFR-a, isti zapis', async () => {
    const o = await okruzenje();
    o.http.dodaj(izdat);
    const a = await o.servis.izdaj(zahtev());
    const b = await o.servis.izdaj(zahtev());
    expect(o.pozivi()).toHaveLength(1);
    expect(b).toEqual(a);
  });

  it('deset istovremeno istim ključem → jedan poziv PFR-a, isti rezultat', async () => {
    const o = await okruzenje();
    o.http.uvek(async () => {
      await new Promise((r) => setTimeout(r, 5));
      return izdat();
    });
    const svi = await Promise.all(Array.from({ length: 10 }, () => o.servis.izdaj(zahtev())));
    expect(o.pozivi()).toHaveLength(1);
    expect(new Set(svi.map((z) => z.rezultat?.pfrBroj))).toEqual(new Set(['AB12CD34-AB12CD34-1043']));
    expect(o.outbox.dogadjaji).toHaveLength(1);
  });

  it('isti ključ, drugo telo → KLJUC_DRUGO_TELO (i posle, i istovremeno)', async () => {
    const o = await okruzenje();
    o.http.uvek(izdat);
    await o.servis.izdaj(zahtev());
    await ocekujGresku(o.servis.izdaj(zahtev({ ocekivaniIznos: zahtev().ocekivaniIznos, kasir: 'Marko Petrović' })), 'KLJUC_DRUGO_TELO');

    const o2 = await okruzenje();
    o2.http.uvek(izdat);
    const [a, b] = await Promise.allSettled([o2.servis.izdaj(zahtev()), o2.servis.izdaj(zahtev({ kasir: 'Marko Petrović' }))]);
    expect(a.status).toBe('fulfilled');
    expect(b.status === 'rejected' && jeFiskalnaGreska(b.reason) && b.reason.kod).toBe('KLJUC_DRUGO_TELO');
    expect(o2.pozivi()).toHaveLength(1);
  });

  it('timeout posle slanja → ishod nepoznat, bez drugog poziva (ni ponovnim izdaj, ni obradiNaCekanju)', async () => {
    const o = await okruzenje();
    o.http.dodaj(timeout);
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('RECONCILING');
    expect(statusIzStanja(z.stanje)).toBe('ishod_nepoznat');
    expect(z.razlozi.map((r) => r.kod)).toEqual(['ishod_nepoznat']);
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(24 * 3600_000);
    const r = await o.servis.obradiNaCekanju();
    expect(r.pokusano).toBe(0);
    expect(o.pozivi()).toHaveLength(1);
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['racun.greska']);
  });

  it('proveriKodPU: nađen → izdat sa podacima iz PFR-a, bez novog slanja', async () => {
    const o = await okruzenje();
    o.http.dodaj(timeout, () => json(200, odgovorIzdat()));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIROVANJE);
    const z = await o.servis.proveriKodPU('k1');
    expect(z.stanje).toBe('FISCALIZED');
    expect(z.rezultat?.pfrBroj).toBe('AB12CD34-AB12CD34-1043');
    expect(z.razlozi).toEqual([]);
    expect(o.http.zahtevi.map((x) => x.metod)).toEqual(['POST', 'GET']);
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['racun.greska', 'racun.fiskalizovan']);
  });

  it('proveriKodPU: dva puta ne postoji → NOT_FISCALIZED, pa GET i tek onda novo slanje novim RequestId-em', async () => {
    const o = await okruzenje();
    const nema = () => json(200, 'null');
    o.http.dodaj(timeout, nema, nema, nema, izdat);
    const prvi = await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIROVANJE);
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('RECONCILING');
    o.sat.pomeri(MIROVANJE);
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('NOT_FISCALIZED');
    const r = await o.servis.obradiNaCekanju();
    expect(r).toEqual({ pokusano: 1, izdato: 1, jos: 0 });
    expect(o.http.zahtevi.map((x) => x.metod)).toEqual(['POST', 'GET', 'GET', 'GET', 'POST']);
    const posts = o.pozivi();
    expect(posts[1]?.zaglavlja['RequestId']).not.toBe(prvi.requestId);
    expect(posts[1]?.telo).toBe(posts[0]?.telo);
  });

  it('proveriKodPU: nejasno → ostaje za proveru', async () => {
    const o = await okruzenje();
    o.http.dodaj(timeout, () => json(500, {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIROVANJE);
    const z = await o.servis.proveriKodPU('k1');
    expect(z.stanje).toBe('RECONCILING');
    expect((await o.skladiste.tok(z.id)).at(-1)?.dogadjaj).toBe('provera_nejasna');
  });

  it('429 pa uspeh: ponavlja se tek posle mirovanja, i tek posle GET-a', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => json(429, {}), () => json(200, 'null'), izdat);
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('NOT_FISCALIZED');
    expect(statusIzStanja(z.stanje)).toBe('u_obradi');
    o.sat.pomeri(30_000);
    expect(await o.servis.obradiNaCekanju()).toEqual({ pokusano: 0, izdato: 0, jos: 1 });
    o.sat.pomeri(MIROVANJE - 30_000);
    expect(await o.servis.obradiNaCekanju()).toEqual({ pokusano: 1, izdato: 1, jos: 0 });
    expect(o.http.zahtevi.map((x) => x.metod)).toEqual(['POST', 'GET', 'POST']);
    const posle = await o.servis.zapis('k1');
    expect(posle?.stanje).toBe('FISCALIZED');
    expect(posle?.pokusaji).toBe(2);
  });

  it('odlaganje raste eksponencijalno', async () => {
    const o = await okruzenje({ mirovanjeMs: 1000 });
    o.http.uvek((r) => (r.metod === 'GET' ? json(200, 'null') : nijeStiglo()));
    const z1 = await o.servis.izdaj(zahtev());
    expect(z1.sledeciPokusaj!.getTime() - o.sat.sad().getTime()).toBe(30_000);
    o.sat.pomeri(30_000);
    await o.servis.obradiNaCekanju();
    const z2 = await o.servis.zapis('k1');
    expect(z2!.sledeciPokusaj!.getTime() - o.sat.sad().getTime()).toBe(60_000);
  });

  it('422 → odbijen, bez ponavljanja', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => json(422, { message: 'Neispravan račun', modelState: [{ property: 'items[0].labels', errors: [2310] }] }));
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('REJECTED');
    expect(z.razlozi[0]?.kod).toBe('odbijen');
    o.sat.pomeri(3600_000);
    expect((await o.servis.obradiNaCekanju()).pokusano).toBe(0);
    expect(o.pozivi()).toHaveLength(1);
  });

  it('401 → sertifikat odbijen, bez ponavljanja', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => json(401, {}));
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('REJECTED');
    expect(z.razlozi[0]?.kod).toBe('sertifikat_odbijen');
  });

  it('istekao sertifikat → za pregled bez ijednog poziva', async () => {
    const m = emostMesto({ okruzenje: 'produkcija', sertifikatVaziDo: new Date('2026-12-01T00:00:00Z') });
    const o = await okruzenje({ mesta: [m] });
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('ZA_PREGLED');
    expect(z.razlozi[0]?.kod).toBe('sertifikat_istekao');
    expect(o.http.zahtevi).toHaveLength(0);
  });

  it('mesto zaključano bez rešenja PU → za pregled bez poziva', async () => {
    const o = await okruzenje({ resenjePU: null });
    const z = await o.servis.izdaj(zahtev());
    expect(z.razlozi[0]?.kod).toBe('mesto_zakljucano');
    expect(o.http.zahtevi).toHaveLength(0);
  });

  it('nema pravila → za pregled; posle ispravke isti ključ izdaje', async () => {
    const o = await okruzenje({ pravila: [pravilo({ redniBroj: 1, prodavnica: 'druga', cilj: MESTO.id }), SVE_OSTALO] });
    o.http.uvek(izdat);
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('ZA_PREGLED');
    expect(z.razlozi[0]?.kod).toBe('nema_pravila');
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['racun.greska']);
    o.pod.pravila = [pravilo({ redniBroj: 1, cilj: MESTO.id }), SVE_OSTALO];
    const posle = await o.servis.izdaj(zahtev());
    expect(posle.stanje).toBe('FISCALIZED');
    expect(posle.razlozi).toEqual([]);
    expect(o.pozivi()).toHaveLength(1);
  });

  it('stavka bez stope → za pregled, PFR se ne zove', async () => {
    const o = await okruzenje();
    const z = await o.servis.izdaj(zahtev({ stavke: [{ ...zahtev().stavke[0]!, pimOznaka: 'Z' }] }));
    expect(z.stanje).toBe('ZA_PREGLED');
    expect(z.razlozi.map((r) => r.kod)).toContain('stavka_bez_stope');
    expect(o.http.zahtevi).toHaveLength(0);
  });

  it('iznos iz PFR-a ≠ naš → ostaje izdat, uz razlog neslaganje_iznosa', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => json(200, odgovorIzdat({ totalAmount: 30199.99 })));
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('FISCALIZED');
    expect(z.razlozi.map((r) => r.kod)).toEqual(['neslaganje_iznosa']);
  });

  it('Minimax mesto bez Minimax provajdera → za pregled', async () => {
    const mm = minimaxMesto();
    const o = await okruzenje({ mesta: [MESTO, mm], pravila: [pravilo({ redniBroj: 1, cilj: mm.id }), SVE_OSTALO] });
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('ZA_PREGLED');
    expect(z.provajder).toBe('minimax');
    expect(o.http.zahtevi).toHaveLength(0);
  });

  it('stope: bez keša pita PFR status', async () => {
    const o = await okruzenje();
    o.sat.pomeri(2 * 24 * 3600_000);
    o.http.dodaj(() => json(200, ODGOVOR_STATUS), izdat);
    const z = await o.servis.izdaj(zahtev());
    expect(z.stanje).toBe('FISCALIZED');
    expect(o.http.zahtevi.map((x) => x.metod)).toEqual(['GET', 'POST']);
  });
});

describe('proveriVezu', () => {
  it('status, stope u keš, važi do sertifikata', async () => {
    const o = await okruzenje({ sertifikatVaziDo: new Date('2027-03-01T00:00:00Z') });
    o.http.dodaj(() => json(200, ODGOVOR_STATUS));
    const v = await o.servis.proveriVezu(MESTO.id);
    expect(v.ok).toBe(true);
    expect(v.sertifikatVaziDo).toEqual(new Date('2027-03-01T00:00:00Z'));
    expect(v.stope?.stope.map((s) => s.oznaka)).toEqual(['Ђ', 'Е', 'А']);
    expect((await o.skladiste.stope(MESTO.id))?.stope).toHaveLength(3);
  });

  it('PFR ne odgovara → nije ok, sa porukom', async () => {
    const o = await okruzenje();
    o.http.dodaj(nijeStiglo);
    const v = await o.servis.proveriVezu(MESTO.id);
    expect(v.ok).toBe(false);
    expect(v.greska).toBeTruthy();
  });
});

describe('zalihe: protiv duplog skidanja', () => {
  const osnova = { provajder: 'emost', vrsta: 'Normal', transakcija: 'Sale', kanal: 'sajt', magacin: 'emost' } as const;
  it.each([
    [{}, true],
    [{ provajder: 'minimax' }, false],
    [{ vrsta: 'Training' }, false],
    [{ vrsta: 'Proforma' }, false],
    [{ vrsta: 'Copy' }, false],
    [{ vrsta: 'Advance' }, false],
    [{ kanal: 'pos', magacin: 'shopify' }, false],
    [{ kanal: 'pos', magacin: 'emost' }, true],
    [{ kanal: 'pos', magacin: 'minimax' }, true],
    [{ transakcija: 'Refund' }, true],
  ] as const)('%o → %s', (izmena, ocekivano) => {
    expect(razduziZalihe({ ...osnova, ...izmena })).toBe(ocekivano);
  });

  it('POS + Shopify magacin: događaj nosi razduziZalihe = false', async () => {
    const o = await okruzenje({ magacin: 'shopify' });
    o.http.dodaj(izdat);
    await o.servis.izdaj(zahtev());
    expect(o.outbox.dogadjaji[0]?.razduziZalihe).toBe(false);
  });

  it('isti događaj se ne objavljuje dvaput', async () => {
    const o = await okruzenje();
    o.http.dodaj(izdat);
    await o.servis.izdaj(zahtev());
    await o.servis.izdaj(zahtev());
    expect(o.outbox.dogadjaji).toHaveLength(1);
  });
});

describe('stanja i skladište', () => {
  const z: ZapisRacuna = {
    id: '1', kljuc: 'k', hesTela: 'h', requestId: '1', provajder: 'emost', vrsta: 'Normal', transakcija: 'Sale',
    prodavnica: 'p', kanal: 'sajt', porudzbina: 'o', kasir: 'WEB KASA', stanje: 'FISCALIZED', razlozi: [], pokusaji: 1,
    kreiran: new Date(0), azuriran: new Date(0), verzija: 1,
  };

  it('nedozvoljen prelaz baca grešku', () => {
    expect(dozvoljenPrelaz('OUTCOME_UNKNOWN', 'SUBMITTING')).toBe(false);
    expect(dozvoljenPrelaz('RECONCILING', 'SUBMITTING')).toBe(false);
    expect(() => prelaz(z, 'SUBMITTING', new Date(), 'x')).toThrow();
    try {
      prelaz(z, 'SUBMITTING', new Date(), 'x');
    } catch (e) {
      expect(jeFiskalnaGreska(e) && e.kod).toBe('NEDOZVOLJEN_PRELAZ');
    }
  });

  it('skladište: konflikt verzije i nepromenljiv PFR broj', async () => {
    const s = new MemorijskoSkladiste();
    await s.sacuvaj(z);
    await ocekujGresku(s.sacuvaj(z), 'KONFLIKT_VERZIJE');
    const rez = { pfrBroj: 'A-A-1', brojac: '1', sdcDateTime: new Date(0), ukupno: 0, porezi: [], verificationUrl: '', journal: '' };
    await s.sacuvaj({ ...z, verzija: 2, rezultat: rez as unknown as NonNullable<ZapisRacuna['rezultat']> });
    await ocekujGresku(s.sacuvaj({ ...z, verzija: 3, rezultat: { ...rez, pfrBroj: 'A-A-2' } as unknown as NonNullable<ZapisRacuna['rezultat']> }), 'NEPROMENLJIV_ZAPIS');
  });

  it('heš tela ne zavisi od redosleda ključeva', () => {
    expect(kanonskiJson({ b: 1, a: [new Date(0), undefined] })).toBe('{"a":["1970-01-01T00:00:00.000Z",null],"b":1}');
    expect(hesTela({ a: 1, b: 2 })).toBe(hesTela({ b: 2, a: 1 }));
  });

  it('log ne sadrži lozinku ni PAK', async () => {
    const o = await okruzenje();
    o.http.dodaj(izdat);
    await o.servis.izdaj(zahtev());
    expect(o.log.kaoTekst()).not.toMatch(/LAZNA-LOZINKA-TEST|LAZNI-PAK-TEST/);
  });
});
