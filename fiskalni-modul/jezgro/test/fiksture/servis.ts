import type { FiskalnoMesto, ResenjePU } from '../../src/domen/fiskalno-mesto.js';
import type { Pravilo } from '../../src/domen/pravilo.js';
import type { HttpZahtev } from '../../src/portovi/http.js';
import { TaxCoreProvider } from '../../src/provajderi/taxcore-provider.js';
import type { FiscalProvider } from '../../src/provajderi/fiscal-provider.js';
import { FiscalService, type Podesavanje } from '../../src/servis/fiscal-service.js';
import type { Magacin } from '../../src/servis/zalihe.js';
import { json, LazniHttp, MemorijskeTajne, MemorijskiLog, MemorijskiOutbox, MemorijskoSkladiste, PomerljiviSat, LazniCitacSertifikata } from '../../src/testing.js';
import { emostMesto, pravilo, SVE_OSTALO } from '../fiksture.js';
import { LOZINKA, PAK, PFX, ODGOVOR_STATUS, odgovorIzdat } from './pfr.js';
import { STOPE, TABELE } from './racun.js';

export const RESENJE: ResenjePU = { broj: '1-2026', ibEsir: 'ESIR-1', verzija: '1.0' };
export const MESTO = emostMesto({ okruzenje: 'produkcija' });

export interface OpcijeOkruzenja {
  mesta?: FiskalnoMesto[];
  pravila?: Pravilo[];
  resenjePU?: ResenjePU | null;
  magacin?: Magacin;
  minimax?: FiscalProvider;
  sertifikatVaziDo?: Date;
  mirovanjeMs?: number;
}

export async function okruzenje(o: OpcijeOkruzenja = {}) {
  const sat = new PomerljiviSat('2026-12-12T13:32:07Z');
  const http = new LazniHttp();
  const log = new MemorijskiLog();
  const skladiste = new MemorijskoSkladiste();
  const outbox = new MemorijskiOutbox();
  const mesta = o.mesta ?? [MESTO];
  const tajne = new MemorijskeTajne();
  for (const m of mesta) if (m.sistem === 'emost') tajne.postavi(m.sertifikatRef, { pfx: PFX, lozinka: LOZINKA, pak: PAK });
  for (const m of mesta) await skladiste.sacuvajStope(m.id, { ...STOPE, preuzeto: sat.sad() });
  const pod: Podesavanje = {
    mesta,
    pravila: o.pravila ?? [pravilo({ redniBroj: 1, cilj: MESTO.id }), SVE_OSTALO],
    tabele: TABELE,
  };
  if (o.resenjePU !== null) pod.resenjePU = o.resenjePU ?? RESENJE;
  const emost = new TaxCoreProvider({
    skladiste,
    http,
    tajne,
    log,
    sat,
    sertifikati: new LazniCitacSertifikata({ jid: 'AB12CD34', ime: 'PRIMER DOO', vaziDo: o.sertifikatVaziDo ?? new Date('2027-06-01T00:00:00Z') }),
  });
  const servis = new FiscalService({
    skladiste,
    outbox,
    sat,
    log,
    podesavanje: async () => pod,
    emost,
    ...(o.minimax ? { minimax: o.minimax } : {}),
    magacin: () => o.magacin ?? 'emost',
    ...(o.mirovanjeMs !== undefined ? { mirovanjeMs: o.mirovanjeMs } : {}),
  });
  const pozivi = (): HttpZahtev[] => http.zahtevi.filter((z) => z.metod === 'POST');
  return { sat, http, log, skladiste, outbox, servis, pod, pozivi, emost };
}

/** Lažni PFR koji „potpisuje“ sve: svaki put nov broj, iznos iz tela zahteva. */
export function pfrPotpisuje(o: Awaited<ReturnType<typeof okruzenje>>) {
  let n = 1042;
  o.http.uvek((z) => {
    // Provera pre ponavljanja: nepoznat RequestId → 200 `null` (kao sandbox).
    if (z.metod === 'GET' && z.url.includes('/invoices/')) return json(200, 'null');
    if (z.metod !== 'POST') return json(200, ODGOVOR_STATUS);
    n++;
    const telo = JSON.parse(z.telo ?? '{}') as { items?: { totalAmount: number }[] };
    const ukupno = Math.round((telo.items ?? []).reduce((s, i) => s + i.totalAmount * 100, 0)) / 100;
    return json(200, odgovorIzdat({ invoiceNumber: `AB12CD34-AB12CD34-${n}`, totalAmount: ukupno, invoiceCounter: `${n}/${n}ПП` }));
  });
}
