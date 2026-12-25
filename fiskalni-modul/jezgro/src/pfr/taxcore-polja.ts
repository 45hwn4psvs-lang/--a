/**
 * JEDINO mesto sa putanjama, zaglavljima i nazivima polja TaxCore API v3 i sa decimalnim oblikom iznosa.
 * Poznato iz PR/AK: /api/v3/status, /attention, /pin, GET /invoices/{requestId}, zaglavlje RequestId,
 * invoiceType, transactionType, buyerId, buyerCostCenterId, referentDocumentNumber, referentDocumentDT,
 * journal, verificationUrl, sdcDateTime. Sve ostalo je TODO(sandbox) i ispravlja se u jednom redu ovde.
 */
import { FiskalnaGreska } from '../domen/greske.js';
import { uDecimalnuKolicinu } from '../domen/kolicina.js';
import { NULA, parseDinari, uDecimalni, type Para } from '../domen/novac.js';
import { isoBeograd } from '../domen/vreme.js';
import type { PorezPoOznaci, PoreskaStopa } from '../domen/tipovi.js';
import type { PripremljenRacun } from '../racun/sastavljanje.js';
import type { RezultatPFR, StatusPFR } from './pfr-connector.js';

export const PUTANJE = {
  status: '/api/v3/status',
  attention: '/api/v3/attention',
  pin: '/api/v3/pin',
  izdaj: '/api/v3/invoices', // TODO(sandbox): putanja za potpis računa
  proveri: (requestId: string) => `/api/v3/invoices/${encodeURIComponent(requestId)}`,
} as const;

export const ZAGLAVLJA = {
  requestId: 'RequestId',
  pak: 'PAC', // TODO(sandbox): naziv zaglavlja za PAK na V-PFR-u
  jezik: 'Accept-Language', // TODO(sandbox): vrednost sr-Cyrl-RS za žurnal na ćirilici
} as const;

export const JEZIK_ZURNALA = 'sr-Cyrl-RS';

const broj = (iznos: Para): number => Number(uDecimalni(iznos));

/** Telo zahteva za potpis računa. `esirBroj` (R-056: IB rešenja + „/“ + verzija) ide u polje `invoiceNumber`. */
export function teloRacuna(r: PripremljenRacun, esirBroj?: string): Record<string, unknown> {
  const telo: Record<string, unknown> = {
    invoiceType: r.vrsta,
    transactionType: r.transakcija,
    cashier: r.kasir, // TODO(sandbox)
    payment: r.placanja.map((p) => ({ amount: broj(p.iznos), paymentType: p.vrsta })), // TODO(sandbox): PR piše payments[], TaxCore v3 payment[]
    items: r.stavke.map((s) => ({ // TODO(sandbox): nazivi polja stavke
      name: s.naziv,
      ...(s.gtin ? { gtin: s.gtin } : {}),
      quantity: Number(uDecimalnuKolicinu(s.kolicina)),
      unitPrice: broj(s.cena),
      labels: s.oznake,
      totalAmount: broj(s.ukupno),
    })),
  };
  if (r.kupac) {
    telo.buyerId = r.kupac.buyerId;
    if (r.kupac.buyerCostCenterId) telo.buyerCostCenterId = r.kupac.buyerCostCenterId;
  }
  if (r.referenca) {
    telo.referentDocumentNumber = r.referenca.pfrBroj;
    telo.referentDocumentDT = isoBeograd(r.referenca.vreme);
  }
  if (r.posTime) telo.dateAndTimeOfIssue = isoBeograd(r.posTime); // TODO(sandbox): vreme ESIR-a
  if (esirBroj) telo.invoiceNumber = esirBroj;
  return telo;
}

function obavezno<T>(v: T | undefined | null, polje: string): T {
  if (v === undefined || v === null) throw new FiskalnaGreska('NEISPRAVAN_ODGOVOR', `PFR odgovor nema polje ${polje}`);
  return v;
}

const iznosIz = (v: unknown, polje: string): Para => parseDinari(String(obavezno(v, polje)));

/** Odgovor PFR-a posle potpisa → naš domen. `journal` ostaje netaknut (CRLF ostaje). */
export function rezultatIzOdgovora(json: unknown): RezultatPFR {
  const o = (json ?? {}) as Record<string, unknown>;
  const porezi: PorezPoOznaci[] = ((o.taxItems as unknown[]) ?? []).map((t) => { // TODO(sandbox)
    const x = t as Record<string, unknown>;
    const porez = iznosIz(x.amount, 'taxItems.amount');
    // PFR vraća samo porez po oznaci; osnovicu dopunjuje naš račun (FiscalService).
    return { oznaka: String(obavezno(x.label, 'taxItems.label')), stopa: Math.round(Number(x.rate ?? 0) * 100), osnovica: NULA, porez };
  });
  const brojac = `${String(obavezno(o.invoiceCounter, 'invoiceCounter'))}`; // TODO(sandbox): + invoiceCounterExtension
  const r: RezultatPFR = {
    pfrBroj: String(obavezno(o.invoiceNumber, 'invoiceNumber')), // TODO(sandbox)
    brojac,
    sdcDateTime: new Date(String(obavezno(o.sdcDateTime, 'sdcDateTime'))),
    ukupno: iznosIz(o.totalAmount, 'totalAmount'), // TODO(sandbox)
    porezi,
    verificationUrl: String(obavezno(o.verificationUrl, 'verificationUrl')),
    journal: String(obavezno(o.journal, 'journal')),
  };
  if (typeof o.signedBy === 'string') r.signedBy = o.signedBy;
  if (typeof o.requestedBy === 'string') r.requestedBy = o.requestedBy;
  if (typeof o.invoiceCounterExtension === 'string') r.ekstenzija = o.invoiceCounterExtension;
  if (typeof o.totalCounter === 'number') r.totalCounter = o.totalCounter;
  if (typeof o.transactionTypeCounter === 'number') r.transactionTypeCounter = o.transactionTypeCounter;
  if (typeof o.messages === 'string') r.poruke = o.messages;
  return r;
}

/** Odgovor `status` → stope i kodovi. */
export function statusIzOdgovora(json: unknown, preuzeto: Date): StatusPFR {
  const o = (json ?? {}) as Record<string, unknown>;
  const stope: PoreskaStopa[] = [];
  const grupe = ((o.allTaxRates as unknown[]) ?? (o.currentTaxRates ? [o.currentTaxRates] : [])) as Record<string, unknown>[]; // TODO(sandbox)
  for (const g of grupe) {
    const vaziOd = new Date(String(g.validFrom ?? '1970-01-01'));
    for (const k of (g.taxCategories as Record<string, unknown>[]) ?? []) {
      for (const t of (k.taxRates as Record<string, unknown>[]) ?? []) {
        stope.push({
          oznaka: String(t.label),
          stopa: Math.round(Number(t.rate) * 100),
          naziv: String(k.name ?? ''),
          kategorija: String(k.categoryType ?? ''),
          vaziOd,
        });
      }
    }
  }
  const s: StatusPFR = { stope: { stope, preuzeto }, kodovi: ((o.gsc as unknown[]) ?? []).map(String) };
  if (typeof o.sdcDateTime === 'string') s.vremePFR = new Date(o.sdcDateTime);
  return s;
}

/** Greške validacije iz 400 odgovora. TODO(sandbox): tačan oblik (modelState). */
export function greskeValidacije(json: unknown): { polje: string; kod: string }[] {
  const o = (json ?? {}) as Record<string, unknown>;
  const ms = (o.modelState as Record<string, unknown>[]) ?? [];
  return ms.flatMap((m) => ((m.errors as unknown[]) ?? []).map((e) => ({ polje: String(m.property ?? ''), kod: String(e) })));
}
