import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { JEDAN_KOMAD } from '../src/domen/kolicina.js';
import { parseDinari } from '../src/domen/novac.js';
import { VrstaPlacanja } from '../src/domen/tipovi.js';
import { MinimaxProvider } from '../src/provajderi/minimax-provider.js';
import { odgovaraFilteru } from '../src/servis/pretraga.js';
import { json, LazniMinimax } from '../src/testing.js';
import { emostMesto, minimaxMesto, pravilo, SVE_OSTALO } from './fiksture.js';
import { zahtev } from './fiksture/racun.js';
import { ODGOVOR_STATUS } from './fiksture/pfr.js';
import { MESTO, okruzenje, pfrPotpisuje } from './fiksture/servis.js';

const MM = minimaxMesto();

async function dvaSistema() {
  const mm = new LazniMinimax();
  const o = await okruzenje({
    mesta: [MESTO, MM],
    pravila: [pravilo({ redniBroj: 1, kanal: 'sajt', cilj: MM.id }), pravilo({ redniBroj: 2, kanal: 'pos', cilj: MESTO.id }), SVE_OSTALO],
    minimax: new MinimaxProvider(mm),
  });
  pfrPotpisuje(o);
  return { o, mm };
}

describe('Minimax kao provajder', () => {
  it('sajt ide u Minimax: isti zapis, broj u Minimax-u, bez razduženja (Minimax razdužuje sam)', async () => {
    const { o, mm } = await dvaSistema();
    const z = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'w1', kanal: 'sajt', kasir: 'WEB KASA' }));
    expect(z.stanje).toBe('FISCALIZED');
    expect(z.provajder).toBe('minimax');
    expect(z.potpis).toBe('minimax');
    expect(z.brojUMinimaxu).toBe('MX-501');
    expect(z.rezultat).not.toHaveProperty('brojUMinimaxu');
    expect(mm.pozivi).toHaveLength(1);
    expect(mm.pozivi[0]?.requestId).toBe(z.requestId);
    expect(o.http.zahtevi).toHaveLength(0);
    expect(o.outbox.dogadjaji[0]).toMatchObject({ vrsta: 'racun.fiskalizovan', razduziZalihe: false });
    // idempotentno i kroz Minimax
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'w1', kanal: 'sajt', kasir: 'WEB KASA' }));
    expect(mm.pozivi).toHaveLength(1);
  });

  it('nepoznat ishod u Minimax-u → provera kroz Minimax', async () => {
    const { o, mm } = await dvaSistema();
    mm.dodaj(() => ({ klasa: 'ISHOD_NEPOZNAT', poruka: 'timeout' }));
    const z = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'w1', kanal: 'sajt' }));
    expect(z.stanje).toBe('RECONCILING');
    o.sat.pomeri(120_000);
    expect((await o.servis.proveriKodPU('w1')).stanje).toBe('RECONCILING');
    o.sat.pomeri(120_000);
    const p = await o.servis.proveriKodPU('w1');
    expect(p.stanje).toBe('NOT_FISCALIZED');
    await o.servis.obradiNaCekanju();
    expect((await o.servis.zapis('w1'))?.stanje).toBe('FISCALIZED');
    expect(mm.pozivi.map((x) => x.requestId)).toEqual([z.requestId, expect.not.stringMatching(z.requestId)]);
  });

  it('neslaganje zbira se ne šalje Minimax-u', async () => {
    const { o, mm } = await dvaSistema();
    const z = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'w1', kanal: 'sajt', ocekivaniIznos: parseDinari('30199.99') }));
    expect(z.stanje).toBe('ZA_PREGLED');
    expect(mm.pozivi).toHaveLength(0);
  });

  it('refundacija Minimax računa iz e-mosta → IZDAO_MINIMAX', async () => {
    const { o } = await dvaSistema();
    const z = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'w1', kanal: 'sajt' }));
    try {
      await o.servis.refundiraj(z.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' } });
      throw new Error('očekivana greška');
    } catch (e) {
      expect(jeFiskalnaGreska(e) && e.kod).toBe('IZDAO_MINIMAX');
    }
  });
});

describe('lista i pretraga', () => {
  async function popuni() {
    const { o } = await dvaSistema();
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'p1', kanal: 'pos' }));
    o.sat.pomeri(60_000);
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'w1', kanal: 'sajt', kasir: 'WEB KASA', porudzbina: 'ORD-2001', vremeOdluke: new Date('2026-12-12T15:00:00Z') }));
    const p1 = await o.servis.zapis('p1');
    await o.servis.refundiraj(p1!.rezultat!.pfrBroj, { kljuc: 'r1', kupac: { buyerId: '20:AB12345' }, stavke: [{ stavka: 1, kolicina: JEDAN_KOMAD }] });
    await o.servis.kopija(p1!.rezultat!.pfrBroj, { kljuc: 'kop1' });
    o.http.dodaj(() => json(422, { message: 'x' }));
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'p2', kanal: 'pos', kasir: 'Đorđe Šećerović', deo: '2' }));
    return o;
  }

  it('filteri po mestu, potpisu, statusu, transakciji, plaćanju, tekstu', async () => {
    const o = await popuni();
    const ids = async (f: Parameters<typeof o.servis.lista>[0]) => (await o.servis.lista(f)).zapisi.map((z) => z.kljuc).sort();
    expect(await ids({})).toEqual(['kop1', 'p1', 'p2', 'r1', 'w1']);
    expect(await ids({ fiskalnoMesto: [MM.id] })).toEqual(['w1']);
    expect(await ids({ potpis: ['v-pfr'] })).toEqual(['kop1', 'p1', 'p2', 'r1']);
    expect(await ids({ status: ['odbijen'] })).toEqual(['p2']);
    expect(await ids({ transakcija: ['Refund'] })).toEqual(['r1']);
    expect(await ids({ vrsta: ['Copy'] })).toEqual(['kop1']);
    expect(await ids({ kanal: ['sajt'] })).toEqual(['w1']);
    expect(await ids({ placanje: [VrstaPlacanja.Card], potpis: ['v-pfr'], status: ['izdat'] })).toEqual(['kop1', 'p1', 'r1']);
    expect(await ids({ tekst: 'ord-2001' })).toEqual(['w1']);
    expect(await ids({ tekst: 'djordje secer' })).toEqual(['p2']);
    expect(await ids({ tekst: '30200' })).toEqual(['kop1', 'p1', 'p2', 'w1']);
    expect(await ids({ tekst: '20:AB12345' })).toEqual(['r1']);
    expect(await ids({ iznosOd: parseDinari('1000'), iznosDo: parseDinari('2000') })).toEqual(['r1']);
    expect(await ids({ od: new Date('2026-12-12T14:30:00Z') })).toEqual(['w1']);
  });

  it('zbir: promet i refundacije samo izdatih, bez kopija; stranica ne menja zbir', async () => {
    const o = await popuni();
    const r = await o.servis.lista({}, { od: 0, broj: 2 });
    expect(r.zapisi).toHaveLength(2);
    expect(r.ukupno).toBe(5);
    expect(r.zbir).toEqual({ broj: 5, promet: parseDinari('60400'), refundacije: parseDinari('1200') });
  });

  it('najnoviji prvi', async () => {
    const o = await popuni();
    const r = await o.servis.lista({ kanal: ['pos'], status: ['izdat'] });
    const vremena = r.zapisi.map((z) => (z.rezultat?.sdcDateTime ?? z.kreiran).getTime());
    expect([...vremena].sort((a, b) => b - a)).toEqual(vremena);
  });

  it('odgovaraFilteru: prazan filter prolazi sve', async () => {
    const o = await popuni();
    for (const z of await o.skladiste.sviZapisi()) expect(odgovaraFilteru(z, {})).toBe(true);
  });
});

describe('stanje fiskalizacije (kartica)', () => {
  it('sertifikat ističe, čekaju izdavanje, za pregled, ishod nepoznat', async () => {
    const m = emostMesto({ okruzenje: 'produkcija', sertifikatVaziDo: new Date('2026-12-30T00:00:00Z') });
    const o = await okruzenje({ mesta: [m, MM] });
    o.http.dodaj(() => json(429, {}));
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'a' }));
    o.pod.pravila = [SVE_OSTALO];
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'b', deo: '2' }));
    const s = await o.servis.stanjeFiskalizacije();
    expect(s).toMatchObject({ cekaIzdavanje: 1, zaPregled: 1, ishodNepoznat: 0 });
    expect(s.mesta.find((x) => x.id === m.id)).toMatchObject({ okruzenje: 'produkcija', potpis: 'v-pfr', sertifikatIsticeZaDana: 17, zakljucano: false });
    expect(s.upozorenja).toEqual(
      expect.arrayContaining([
        { kod: 'sertifikat_istice', mestoId: m.id, dana: 17 },
        { kod: 'ceka_izdavanje', broj: 1 },
        { kod: 'za_pregled', broj: 1 },
      ]),
    );
  });

  it('sa proverom veze: Minimax bez provajdera nije dostupan', async () => {
    const o = await okruzenje({ mesta: [MESTO, MM] });
    o.http.uvek(() => json(200, ODGOVOR_STATUS));
    const s = await o.servis.stanjeFiskalizacije({ proveriVezu: true });
    expect(s.mesta.map((x) => [x.id, x.veza])).toEqual([[MESTO.id, true], [MM.id, false]]);
    expect(s.upozorenja).toContainEqual({ kod: 'veza', mestoId: MM.id });
  });
});
