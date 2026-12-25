// Repro za pregled 36699dd..dba888a (Opus pregled 4). Testovi PROLAZE kad potvrđuju opisano ponašanje.
import { describe, expect, it } from 'vitest';
import { jeFiskalnaGreska } from '../src/domen/greske.js';
import { HttpGreska } from '../src/portovi/http.js';
import { json } from '../src/testing.js';
import { ODGOVOR_STATUS } from './fiksture/pfr.js';
import { zahtev } from './fiksture/racun.js';
import { okruzenje } from './fiksture/servis.js';

const MINUT = 60_000;
const DAN = 24 * 60 * MINUT;

async function greska(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return jeFiskalnaGreska(e) ? e.kod : String(e);
  }
  return 'bez greške';
}

describe('R4-1 PRODAJA_NA_PROVERI (409 + Retry-After) i kad je potrebna odluka operatera', () => {
  it('403 pri slanju, GET trajno bez odgovora (npr. stari sertifikat istekao): prodaja blokirana, odbaci odbijen, alarm tek posle 7 dana', async () => {
    const o = await okruzenje();
    o.http.uvek((z) => {
      if (z.metod === 'POST') return json(403, {});
      if (z.url.includes('/invoices/')) return new HttpGreska('pre_slanja', 'tls', 'certificate expired');
      return json(200, ODGOVOR_STATUS);
    });
    expect((await o.servis.izdaj(zahtev())).stanje).toBe('REJECTED');
    const kodovi: string[] = [];
    kodovi.push(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k2' }))));
    const odbaci = await greska(o.servis.odbaci('k1', { operater: 'ana', razlog: 'stari sertifikat istekao' }));
    const alarmiPre = o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']);
    for (let i = 0; i < 8; i++) {
      o.sat.pomeri(DAN);
      await o.servis.naknadnaProvera();
    }
    kodovi.push(await greska(o.servis.izdaj(zahtev({ kljucIdempotentnosti: 'k3' }))));
    const odbaci2 = await greska(o.servis.odbaci('k1', { operater: 'ana', razlog: 'stari sertifikat istekao' }));
    const alarmi = o.log.zapisi.filter((x) => x.polja?.['alarm']).map((x) => x.polja?.['alarm']);
    console.log('R4-1', { kodovi, odbaci, odbaci2, alarmiPre, alarmi });
    expect(kodovi).toEqual(['PRODAJA_NA_PROVERI', 'PRODAJA_NA_PROVERI']);
    expect(odbaci).toBe('NEDOZVOLJENA_RADNJA');
    expect(odbaci2).toBe('NEDOZVOLJENA_RADNJA');
    expect(alarmiPre).toEqual([]);
  });
});
