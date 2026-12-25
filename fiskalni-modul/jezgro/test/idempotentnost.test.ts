// Regresije nalaza iz docs/pregledi/2026-12-25-opus-idempotentnost.md. Pravilo: nikad dva računa za jednu prodaju.
import { describe, expect, it } from 'vitest';
import { FiskalnaGreska, jeFiskalnaGreska } from '../src/domen/greske.js';
import { parseDinari as din } from '../src/domen/novac.js';
import { HttpGreska } from '../src/portovi/http.js';
import { TaxCoreProvider } from '../src/provajderi/taxcore-provider.js';
import { FiscalService, type OpcijeServisa } from '../src/servis/fiscal-service.js';
import { json, MemorijskeTajne, MemorijskoSkladiste } from '../src/testing.js';
import { emostMesto, pravilo, SVE_OSTALO } from './fiksture.js';
import { LOZINKA, odgovorIzdat, PAK, PFX } from './fiksture/pfr.js';
import { D, zahtev } from './fiksture/racun.js';
import { MESTO, okruzenje } from './fiksture/servis.js';
import { lazniVpfr } from './fiksture/vpfr.js';

const MIN = 120_000; // podrazumevani period mirovanja
const ORD = 'ORD-01RS010703-1012';
const KUPAC = { buyerId: '20:AB12345' };
type Okruzenje = Awaited<ReturnType<typeof okruzenje>>;

async function greska(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return jeFiskalnaGreska(e) ? e.kod : String(e);
  }
  return 'bez greške';
}

/** Druga instanca nad istim skladištem (drugi proces ili restart). */
function drugaInstanca(o: Okruzenje, p: Partial<OpcijeServisa> = {}): FiscalService {
  return new FiscalService({ skladiste: o.skladiste, outbox: o.outbox, sat: o.sat, log: o.log, podesavanje: async () => o.pod, emost: o.emost, magacin: () => 'emost', ...p });
}

// Avans 10.000 od 30.200: kupac na konačnom plaća samo ostatak.
const konacni = (kljuc: string) =>
  zahtev({ kljucIdempotentnosti: kljuc, kanal: 'sajt', kasir: 'WEB KASA', placanja: [{ naziv: 'Kartica (banka)', iznos: din('20200') }] });
const avans = (kljuc: string, iznos: string) => ({
  kljuc,
  prodavnica: 'tapete',
  kanal: 'sajt' as const,
  porudzbina: ORD,
  vremeOdluke: D,
  kasir: 'WEB KASA',
  placanja: [{ naziv: 'Kartica (banka)', iznos: din(iznos) }],
  iznos: din(iznos),
  oznakeStavki: ['S20' as const],
  ukupnoPorudzbine: din('30200'),
});

describe('nalaz 1: period mirovanja', () => {
  it('„Proveri kod PU“ odmah posle isteka roka ne pokreće novo slanje', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 20_000, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('RECONCILING');
    await o.servis.obradiNaCekanju();
    expect(o.http.zahtevi.map((z) => z.metod)).toEqual(['POST']);
    o.sat.pomeri(MIN);
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });

  it('jedan odgovor „ne postoji“ nije dovoljan', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: MIN + 30_000, odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('RECONCILING');
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('RECONCILING'); // druga provera prerano
    await o.servis.obradiNaCekanju();
    o.sat.pomeri(MIN);
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });
});

describe('nalaz 2: svako ponavljanje ide posle GET-a', () => {
  it('503 posle prosleđivanja je nepoznat ishod', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { odgovor: '503' } : {}));
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('RECONCILING');
    o.sat.pomeri(MIN);
    await o.servis.obradiNaCekanju();
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });

  it('greška pogrešno označena kao pre_slanja: GET nalazi račun, nema drugog POST-a', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { odgovor: 'pre_slanja' } : {}));
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('NOT_FISCALIZED');
    o.sat.pomeri(MIN);
    await o.servis.obradiNaCekanju();
    expect((await o.servis.zapis('k1'))?.stanje).toBe('FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });

  it('429 poštuje Retry-After', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => ({ status: 429, zaglavlja: { 'Retry-After': '600' }, telo: '' }));
    const z = await o.servis.izdaj(zahtev());
    expect(z.sledeciPokusaj!.getTime() - o.sat.sad().getTime()).toBe(600_000);
  });
});

describe('nalaz 3: oporavak posle prekida', () => {
  it('SUBMITTING posle restarta ide na proveru, a zakasneli odgovor se ne gubi', async () => {
    const o = await okruzenje();
    let pusti!: () => void;
    const ceka = new Promise<void>((r) => (pusti = r));
    o.http.dodaj(async () => {
      await ceka;
      return json(200, odgovorIzdat());
    });
    const prvi = o.servis.izdaj(zahtev());
    await new Promise((r) => setTimeout(r, 5));
    const posleRestarta = drugaInstanca(o);
    expect((await posleRestarta.oporavi()).naProveru).toBe(0); // još nije isteklo
    o.sat.pomeri(2 * MIN);
    expect((await posleRestarta.oporavi()).naProveru).toBe(1);
    expect((await posleRestarta.zapis('k1'))?.stanje).toBe('RECONCILING');
    pusti();
    expect((await prvi).stanje).toBe('FISCALIZED');
    expect(o.pozivi()).toHaveLength(1);
  });

  it('pad posle RECEIVED: oporavak šalje jednom', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    let pad = true;
    const servis = drugaInstanca(o, {
      podesavanje: async () => {
        if (pad) throw new Error('pad');
        return o.pod;
      },
    });
    await expect(servis.izdaj(zahtev())).rejects.toThrow('pad');
    pad = false;
    o.sat.pomeri(MIN);
    await servis.obradiNaCekanju();
    expect((await servis.zapis('k1'))?.stanje).toBe('FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });

  it('pad između rezervacije ključa i upisa zapisa: isti ključ nastavlja', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const sacuvaj = o.skladiste.sacuvaj.bind(o.skladiste);
    o.skladiste.sacuvaj = async () => {
      o.skladiste.sacuvaj = sacuvaj;
      throw new Error('pad');
    };
    await expect(o.servis.izdaj(zahtev())).rejects.toThrow('pad');
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });

  it('pad bez zapisa, pa nov ključ za istu prodaju: i dalje jedan račun', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const sacuvaj = o.skladiste.sacuvaj.bind(o.skladiste);
    o.skladiste.sacuvaj = async () => {
      o.skladiste.sacuvaj = sacuvaj;
      throw new Error('pad');
    };
    await expect(o.servis.izdaj(zahtev())).rejects.toThrow('pad');
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    const a = await o.servis.izdaj(zahtev()); // stari ključ se vraća
    expect(a.id).toBe(b.id);
    expect(pfr.svi()).toHaveLength(1);
  });
});

describe('nalaz 4: idempotentnost po prodaji', () => {
  it('nov ključ dok je ishod nepoznat vraća isti zapis', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 5000, odgovor: 'timeout' } : {}));
    const a = await o.servis.izdaj(zahtev());
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'webhook-2', vremeOdluke: new Date() }));
    expect(b.id).toBe(a.id);
    expect(pfr.svi()).toHaveLength(1);
  });

  it('istovremeno iz dve instance, različitim ključevima: jedan POST; `deo` dozvoljava drugi račun', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const [a, b] = await Promise.all([o.servis.izdaj(zahtev()), drugaInstanca(o).izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))]);
    expect(a.id).toBe(b.id);
    expect(pfr.svi()).toHaveLength(1);
    const c = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3', deo: 'paket-2' }));
    expect(c.id).not.toBe(a.id);
    expect(pfr.svi()).toHaveLength(2);
  });

  it('posle odbijanja prodaja je slobodna za nov ključ', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => json(422, {}), () => json(200, odgovorIzdat()));
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('REJECTED');
    expect((await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))).stanje).toBe('FISCALIZED');
  });

  it('nov ključ posle ZA_PREGLED gasi stari zapis, koji se više ne može poslati', async () => {
    const o = await okruzenje({ pravila: [SVE_OSTALO] });
    const pfr = lazniVpfr(o);
    const a = await o.servis.izdaj(zahtev());
    o.pod.pravila = [pravilo({ redniBroj: 1, cilj: MESTO.id }), SVE_OSTALO];
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect(b.stanje).toBe('FISCALIZED');
    const stari = await o.servis.izdaj(zahtev());
    expect([stari.id, stari.stanje]).toEqual([a.id, 'OTKAZAN']);
    expect(pfr.svi()).toHaveLength(1);
  });

  it('otkazivanje samo posle GET-a koji kaže da računa nema', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => new HttpGreska('posle_slanja', 'timeout', 't'));
    o.http.uvek(() => json(200, 'null'));
    await o.servis.izdaj(zahtev());
    expect(await greska(o.servis.otkazi('k1'))).toBe('NEDOZVOLJENA_RADNJA');
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    expect((await o.servis.otkazi('k1')).stanje).toBe('OTKAZAN');
    await o.servis.obradiNaCekanju();
    expect(o.pozivi()).toHaveLength(1);
  });

  it('prestar zahtev se ne šalje ponovo, nego ide na proveru uz upozorenje', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => new HttpGreska('pre_slanja', 'mreza', 'ECONNREFUSED'));
    o.http.uvek(() => json(200, 'null'));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(3 * 3600_000);
    await o.servis.obradiNaCekanju();
    const z = await o.servis.zapis('k1');
    expect(z?.stanje).toBe('RECONCILING');
    expect(z?.razlozi.map((r) => r.kod)).toContain('ogranicenje_ponavljanja');
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    expect((await o.servis.proveriKodPU('k1')).stanje).toBe('RECONCILING');
    expect((await o.servis.otkazi('k1')).stanje).toBe('OTKAZAN');
    expect(o.pozivi()).toHaveLength(1);
  });
});

describe('nalaz 5 (deo): refundacija iz dve instance', () => {
  it('atomični ključ prodaje ne dozvoljava dve refundacije istog ostatka', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    const prodaja = await o.servis.izdaj(zahtev());
    const rez = await Promise.allSettled([
      o.servis.refundiraj(prodaja.rezultat!.pfrBroj, { kljuc: 'r-1', kupac: KUPAC }),
      drugaInstanca(o).refundiraj(prodaja.rezultat!.pfrBroj, { kljuc: 'r-2', kupac: KUPAC }),
    ]);
    expect(rez.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(pfr.svi('Normal/Refund')).toHaveLength(1);
  });
});

describe('nalaz 5 (deo): avansni lanac iz dve instance', () => {
  it('istovremeno zatvaranje i povraćaj ne refundiraju isti avans dvaput', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    await o.servis.otvoriAvans(avans('a1', '10000'));
    await Promise.allSettled([
      o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1'), poslednji: true }),
      drugaInstanca(o).vratiAvans(ORD, { kljuc: 'v1', kupac: KUPAC }),
    ]);
    expect(pfr.svi('Advance/Refund')).toHaveLength(1);
  });
});

describe('nalaz 6: avansni lanac sa nerazrešenim dokumentom', () => {
  it('zatvaranje novim ključem ne izdaje drugi konačni', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 3 ? { potpisPosleMs: 3000, odgovor: 'timeout' } : {}));
    await o.servis.otvoriAvans(avans('a1', '10000'));
    const [, k1] = await o.servis.zatvoriAvans(ORD, { zahtev: konacni('z1'), poslednji: true });
    expect(k1?.stanje).toBe('RECONCILING');
    o.sat.pomeri(MIN);
    expect(await greska(o.servis.zatvoriAvans(ORD, { zahtev: konacni('z2'), poslednji: true }))).toBe('NEDOZVOLJENA_RADNJA');
    expect((await o.servis.proveriKodPU('z1:konacni')).stanje).toBe('FISCALIZED');
    expect(await greska(o.servis.zatvoriAvans(ORD, { zahtev: konacni('z3'), poslednji: true }))).toBe('NEDOZVOLJENA_RADNJA');
    expect(pfr.svi('Normal/Sale')).toHaveLength(1);
    expect(pfr.svi('Advance/Refund')).toHaveLength(1);
  });

  it('otkazan konačni pod starim ključem ne povlači novu refundaciju avansa', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    await o.servis.otvoriAvans(avans('a1', '10000'));
    // Konačni ne pokriva avans → za pregled, pa otkazan.
    const mali = zahtev({ kljucIdempotentnosti: 'z1', kanal: 'sajt', stavke: [zahtev().stavke[1]!], placanja: [{ naziv: 'Kartica (banka)', iznos: din('1200') }], ocekivaniIznos: din('1200') });
    await o.servis.zatvoriAvans(ORD, { zahtev: mali, poslednji: true });
    await o.servis.otkazi('z1:konacni');
    expect(await greska(o.servis.zatvoriAvans(ORD, { zahtev: mali, poslednji: false }))).toBe('NEDOZVOLJENA_RADNJA');
    expect(pfr.svi('Advance/Refund')).toHaveLength(0);
  });

  it('povraćaj novim ključem dok je prethodni nepoznat se odbija', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 2 ? { odgovor: 'timeout' } : {}));
    await o.servis.otvoriAvans(avans('a1', '10000'));
    await o.servis.vratiAvans(ORD, { kljuc: 'v1', kupac: KUPAC });
    expect(await greska(o.servis.vratiAvans(ORD, { kljuc: 'v2', kupac: KUPAC }))).toBe('NEDOZVOLJENA_RADNJA');
    expect(pfr.svi('Advance/Refund')).toHaveLength(1);
  });

  it('ista uplata avansa pod novim ključem vraća raniju', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    await o.servis.otvoriAvans(avans('a1', '10000'));
    const b = await o.servis.dodajUplatu(avans('a2', '5000'));
    const c = await o.servis.dodajUplatu(avans('a2-ponovo', '5000'));
    expect(c.id).toBe(b.id);
    await o.servis.dodajUplatu({ ...avans('a3', '5000'), deo: 'rata-3' });
    expect(pfr.svi('Advance/Sale')).toHaveLength(3);
  });
});

describe('nalaz 7: RequestId po pokušaju otkriva duplikat', () => {
  it('oba računa su nađena; višak dobija zapis, upozorenje i može se stornirati', async () => {
    const o = await okruzenje();
    // Prvi POST potpisan tek posle dve provere (mirovanje prekratko), drugi odmah, odgovor izgubljen.
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { potpisPosleMs: 5 * MIN, odgovor: 'timeout' } : i === 2 ? { odgovor: 'timeout' } : {}));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    o.sat.pomeri(MIN);
    await o.servis.proveriKodPU('k1');
    await o.servis.obradiNaCekanju();
    expect(new Set(pfr.racuni.map((r) => r.requestId)).size).toBe(2);
    o.sat.pomeri(5 * MIN);
    const z = await o.servis.proveriKodPU('k1');
    expect(z.stanje).toBe('FISCALIZED');
    expect(z.razlozi.map((r) => r.kod)).toEqual(['duplikat_kod_pu']);
    const svi = await o.skladiste.sviZapisi();
    expect(svi.map((x) => x.rezultat?.pfrBroj).sort()).toEqual(pfr.svi().sort());
    const visak = svi.find((x) => x.id !== z.id)!;
    expect((await o.servis.storno(visak.rezultat!.pfrBroj, { kljuc: 's1', razlog: 'duplikat' })).stanje).toBe('FISCALIZED');
    expect(o.outbox.dogadjaji.filter((d) => d.vrsta === 'racun.fiskalizovan')).toHaveLength(1);
  });
});

describe('nalaz 8: greška posle slanja nije odbijanje', () => {
  it('TLS greška posle slanja → nepoznat ishod; nov ključ ne pravi drugi račun', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o, (i) => (i === 1 ? { odgovor: 'tls_posle' } : {}));
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('RECONCILING');
    await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k1-ponovo' }));
    expect(pfr.svi()).toHaveLength(1);
  });

  it('FiskalnaGreska iz konektora posle slanja nije REJECTED', async () => {
    const o = await okruzenje();
    o.emost.izdaj = async () => {
      throw new FiskalnaGreska('NEISPRAVAN_ODGOVOR', 'nečitljivo');
    };
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('RECONCILING');
  });

  it('posle odbijenog sertifikata nov ključ prvo proverava stari RequestId', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => json(403, {}), () => json(200, odgovorIzdat()));
    const a = await o.servis.izdaj(zahtev());
    // Pre mirovanja se ne pita i ne šalje.
    expect(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2a' })))).toBe('PRODAJA_NA_PROVERI');
    expect(o.http.zahtevi.map((z) => z.metod)).toEqual(['POST']);
    o.sat.pomeri(MIN);
    const b = await o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }));
    expect(b.id).toBe(a.id);
    expect(o.http.zahtevi.map((z) => z.metod)).toEqual(['POST', 'GET']);
  });
});

describe('nalaz 9: nađen račun mora biti naš', () => {
  it.each([
    ['drugi UID', { requestedBy: 'ZZ99ZZ99', signedBy: 'ZZ99ZZ99' }],
    ['refundacija umesto prodaje', { invoiceCounter: '7/7ПР', invoiceCounterExtension: 'ПР' }],
  ])('%s → ostaje na proveri, ne šalje se ponovo', async (_, izmena) => {
    const o = await okruzenje();
    o.http.dodaj(() => new HttpGreska('posle_slanja', 'timeout', 't'));
    o.http.uvek(() => json(200, odgovorIzdat(izmena)));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    const z = await o.servis.proveriKodPU('k1');
    expect(z.stanje).toBe('RECONCILING');
    expect(z.razlozi.map((r) => r.kod)).toContain('tudji_racun');
    await o.servis.obradiNaCekanju();
    expect(o.pozivi()).toHaveLength(1);
  });

  it('drugi iznos (isti UID i vrsta) → prihvaćen uz `neslaganje_iznosa`, ne šalje se ponovo', async () => {
    const o = await okruzenje();
    o.http.dodaj(() => new HttpGreska('posle_slanja', 'timeout', 't'));
    o.http.uvek(() => json(200, odgovorIzdat({ totalAmount: 1200 })));
    await o.servis.izdaj(zahtev());
    o.sat.pomeri(MIN);
    const z = await o.servis.proveriKodPU('k1');
    expect([z.stanje, z.razlozi.map((r) => r.kod)]).toEqual(['FISCALIZED', ['neslaganje_iznosa']]);
    await o.servis.obradiNaCekanju();
    expect(o.pozivi()).toHaveLength(1);
  });

  it('id zapisa i RequestId ne zavise samo od klijentovog ključa', async () => {
    const a = await okruzenje();
    const b = await okruzenje();
    lazniVpfr(a);
    lazniVpfr(b);
    const za = await a.servis.izdaj(zahtev());
    const zb = await b.servis.izdaj(zahtev());
    expect(za.id).not.toBe(zb.id);
    expect(za.id).toMatch(/^\d{1,32}$/);
    expect(za.requestId).not.toBe(zb.requestId);
  });
});

describe('nalaz 12: organizacija', () => {
  it('ide u zapis i događaj; tuđe mesto, zapis i tajna se ne koriste', async () => {
    const mesto = emostMesto({ okruzenje: 'produkcija', organizationId: 'org-a' });
    const o = await okruzenje({ mesta: [mesto] });
    const pfr = lazniVpfr(o);
    const a = drugaInstanca(o, { organizationId: 'org-a' });
    const z = await a.izdaj(zahtev());
    expect(z.organizationId).toBe('org-a');
    expect(o.outbox.dogadjaji[0]?.organizationId).toBe('org-a');

    const b = drugaInstanca(o, { organizationId: 'org-b', skladiste: new MemorijskoSkladiste() });
    expect((await b.izdaj(zahtev())).stanje).toBe('ZA_PREGLED'); // mesto pripada org-a
    const nadDeljenim = drugaInstanca(o, { organizationId: 'org-b' });
    expect(await nadDeljenim.zapis('k1')).toBeUndefined();
    expect(pfr.svi()).toHaveLength(1);

    const tajne = new MemorijskeTajne().postavi(mesto.sertifikatRef, { organizationId: 'org-b', pfx: PFX, lozinka: LOZINKA, pak: PAK });
    const emost = new TaxCoreProvider({ skladiste: o.skladiste, http: o.http, tajne, log: o.log, sat: o.sat });
    const c = await drugaInstanca(o, { organizationId: 'org-a', emost }).izdaj(zahtev({ kljucIdempotentnosti: 'k9', porudzbina: 'ORD-9' }));
    expect(c.stanje).toBe('NOT_FISCALIZED');
    expect(pfr.svi()).toHaveLength(1);
  });
});

describe('nalaz 14: upisi posle FISCALIZED', () => {
  it('pad outbox-a ne skriva izdat račun; oporavak objavljuje događaj', async () => {
    const o = await okruzenje();
    lazniVpfr(o);
    const objavi = o.outbox.objavi.bind(o.outbox);
    o.outbox.objavi = async () => {
      o.outbox.objavi = objavi;
      throw new Error('outbox nedostupan');
    };
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('FISCALIZED');
    expect(o.outbox.dogadjaji).toHaveLength(0);
    expect((await o.servis.oporavi()).dovrseno).toBe(1);
    expect((await o.servis.oporavi()).dovrseno).toBe(0);
    expect(o.outbox.dogadjaji.map((d) => d.vrsta)).toEqual(['racun.fiskalizovan']);
  });

  it('pad upisa lanca ne dovodi do druge refundacije avansa', async () => {
    const o = await okruzenje();
    const pfr = lazniVpfr(o);
    await o.servis.otvoriAvans(avans('a1', '10000'));
    const sacuvajLanac = o.skladiste.sacuvajLanac.bind(o.skladiste);
    let padovi = 1;
    o.skladiste.sacuvajLanac = async (l) => {
      if (padovi-- > 0) throw new Error('pad');
      return sacuvajLanac(l);
    };
    await o.servis.vratiAvans(ORD, { kljuc: 'v1', kupac: KUPAC });
    expect(await greska(o.servis.vratiAvans(ORD, { kljuc: 'v2', kupac: KUPAC }))).toBe('AVANS_ZATVOREN');
    expect(pfr.svi('Advance/Refund')).toHaveLength(1);
  });
});
