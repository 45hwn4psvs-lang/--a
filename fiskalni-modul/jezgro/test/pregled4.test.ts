// Regresije iz četvrtog Opus pregleda (docs/pregledi/2026-12-25-opus-pregled-4.md). R4-1 je repro test okrenut na
// ispravno ponašanje.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseDinari } from '../src/domen/novac.js';
import { VrstaPlacanja } from '../src/domen/tipovi.js';
import { HttpGreska } from '../src/portovi/http.js';
import { FiscalService, type OpcijeServisa } from '../src/servis/fiscal-service.js';
import { json } from '../src/testing.js';
import { odgovorIzdat, ODGOVOR_STATUS } from './fiksture/pfr.js';
import { STOPE, zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje, pfrPotpisuje } from './fiksture/servis.js';

const SAT = 60 * 60_000;
type Okruzenje = Awaited<ReturnType<typeof okruzenje>>;

async function greska(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return jeFiskalnaGreska(e) ? e.kod : String(e);
  }
  return 'bez greške';
}
const drugaInstanca = (o: Okruzenje, p: Partial<OpcijeServisa> = {}): FiscalService =>
  new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', ...p });
const alarmi = (o: Okruzenje) => o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']);
const greske = (o: Okruzenje) => o.outbox.dogadjaji.filter((d) => d.vrsta === 'racun.greska').length;
const ODLUKA = { operater: 'ana', razlog: 'stari sertifikat istekao' };

/** POST vraća 403, a GET po računu trajno ne dobija odgovor. */
async function odbijenBezProvere() {
  const o = await okruzenje();
  const stanje = { post403: true };
  o.http.uvek((z) => {
    if (z.metod === 'POST') return stanje.post403 ? json(403, {}) : json(200, odgovorIzdat({ invoiceNumber: 'AB12CD34-AB12CD34-9' }));
    if (z.url.includes('/invoices/')) return new HttpGreska('pre_slanja', 'tls', 'certificate expired');
    return json(200, ODGOVOR_STATUS);
  });
  expect((await o.servis.izdaj(zahtev())).stanje).toBe('REJECTED');
  return { o, stanje };
}

describe('R4-1 prodaja blokirana ranijim pokušajem koji ne može da se proveri', () => {
  it('posle 24 h: trajan kod, jedan alarm i jedan racun.greska na ranijem zapisu, pa `odbaci` otvara prodaju', async () => {
    const { o, stanje } = await odbijenBezProvere();
    // Unutar 24 h je to prolazno: ponoviti, a operater još ne sme da odbaci.
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
    expect(await greska(o.servis.odbaci('k1', ODLUKA))).toBe('NEDOZVOLJENA_RADNJA');
    expect(alarmi(o)).toEqual([]);

    o.sat.pomeri(25 * SAT);
    // Blokada tek kad ni naknadna provera u pozadini ne dobije odgovor.
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2a' })))).toBe('PRODAJA_NA_PROVERI');
    await o.servis.naknadnaProvera();
    const pre = greske(o);
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' })))).toBe('PRODAJA_BLOKIRANA');
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k4' })))).toBe('PRODAJA_BLOKIRANA');
    expect(alarmi(o)).toEqual(['prodaja_blokirana']);
    expect(greske(o) - pre).toBe(1);
    expect((await o.servis.zapis('k1'))!.razlozi.map((r) => r.kod)).toContain('provera_bez_odgovora');

    // Razlog je obavezan i kad je odluka dozvoljena.
    expect(await greska(o.servis.odbaci('k1', { operater: 'ana', razlog: ' ' }))).toBe('NEDOZVOLJENA_RADNJA');
    expect(await greska(o.servis.odbaci('k1', ODLUKA))).toBe('NEDOZVOLJENA_RADNJA');
    expect((await o.servis.odbaci('k1', { ...ODLUKA, potvrdaNePostoji: { dokaz: 'portal PU: nema računa' } })).odluka?.vrsta).toBe('odbaceno');
    stanje.post403 = false;
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k5' }))).stanje).toBe('FISCALIZED');
  });

  it('tuđ nalaz blokira odmah (bez čekanja 24 h)', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return json(200, odgovorIzdat({ invoiceNumber: 'ZZ99ZZ99-ZZ99ZZ99-1', requestedBy: 'ZZ99ZZ99', signedBy: 'ZZ99ZZ99' }));
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_BLOKIRANA');
    expect(alarmi(o)).toEqual(['prodaja_blokirana']);
  });
});

describe('R4-4 GET pod bravom ima rok', () => {
  it('PFR koji ne odgovara ne drži bravu prodaje: zahtev se vraća kao prolazan', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return new Promise(() => undefined);
      return json(200, ODGOVOR_STATUS);
    });
    await o.servis.izdaj(zahtev());
    const s = drugaInstanca(o, { rokProvereMs: 50 });
    expect(await greska(s.izdaj(zahtev({ kljucIdempotentnosti: 'k2' })))).toBe('PRODAJA_NA_PROVERI');
  }, 3000);
});

describe('R4-5 rupa u totalCounter', () => {
  it('alarm kaže uslov, nosi potpisnika i opseg, i ne duplira se ni kad dve instance proveravaju uporedo', async () => {
    const o = await okruzenje();
    const brojevi = [1, 4];
    let n = 0;
    o.http.uvek((z) => {
      if (z.metod !== 'POST') return json(200, ODGOVOR_STATUS);
      const t = brojevi[n++]!;
      return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${t}`, totalCounter: t, sdcDateTime: o.sat.sad().toISOString() }));
    });
    for (let i = 0; i < 2; i++) await o.servis.izdaj(zahtev({ kljucIdempotentnosti: `k${i}`, porudzbina: `P-${i}` }));
    o.sat.pomeri(25 * SAT);
    const [a, b] = await Promise.all([o.servis.proveriBrojac(), drugaInstanca(o).proveriBrojac()]);
    expect(a + b).toBe(1);
    const zapis = o.log.zapisi.filter((x) => x.polja?.['alarm'] === 'rupa_u_brojacu');
    expect(zapis).toHaveLength(1);
    expect(zapis[0]!.poruka).toMatch(/van ovog servisa/);
    expect(zapis[0]!.polja).toMatchObject({ opseg: '2–3', potpisnik: expect.any(String) });
  });
});

describe('R4-7 naziv avansa uvezenog lanca ide iz PIM tabele, ne iz stope', () => {
  it('opšta stopa 19 % je i dalje šifra 10', async () => {
    const o = await okruzenje();
    await o.skladiste.sacuvajStope(MESTO.id, { preuzeto: o.sat.sad(), stope: STOPE.stope.map((s) => (s.oznaka === 'Ђ' ? { ...s, stopa: 1900 } : s)) });
    pfrPotpisuje(o);
    const iznos = parseDinari('30200');
    await o.servis.uveziAvans({
      porudzbina: zahtev().porudzbina,
      fiskalnoMestoId: MESTO.id,
      izvorniSistem: 'Minimax',
      pfrBroj: 'XY12XY12-XY12XY12-77',
      vreme: new Date('2026-11-20T10:00:00Z'),
      kasir: 'WEB KASA',
      placanja: [{ vrsta: VrstaPlacanja.WireTransfer, iznos }],
      specifikacija: { 'Ђ': iznos },
    });
    await o.servis.zatvoriAvans(zahtev().porudzbina, { zahtev: zahtev({ kljucIdempotentnosti: 'z1', placanja: [] }), poslednji: true });
    const telo = JSON.parse(o.pozivi()[0]!.telo ?? '{}') as { items: { name: string }[] };
    expect(telo.items.map((i) => i.name)).toEqual(['10: Аванс']);
  });
});
