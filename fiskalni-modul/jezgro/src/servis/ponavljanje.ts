/** Čista pravila protiv dvostrukih računa: kad je prodaja slobodna, kad se sme ponovo i da li je nađen račun naš. */
import type { FiskalnoMesto } from '../domen/fiskalno-mesto.js';
import type { Transakcija, VrstaRacuna } from '../domen/tipovi.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { ZapisRacuna } from '../domen/zapis.js';
import type { RezultatPFR } from '../pfr/pfr-connector.js';
import { hesTela, kanonskiJson } from './idempotentnost.js';

/** Dokument sigurno ne postoji kod PU i neće biti poslat: ne zauzima ni prodaju ni količinu. */
export const oslobodjen = (z: ZapisRacuna): boolean => z.stanje === 'REJECTED' || z.stanje === 'OTKAZAN';

/** Zaustavljen pre ijednog slanja. */
export const nikadPoslat = (z: ZapisRacuna): boolean => z.stanje === 'ZA_PREGLED' && z.pokusaji === 0;

/** Još se ne zna hoće li ovaj dokument postojati kod PU. */
export const nerazresen = (z: ZapisRacuna): boolean => z.stanje !== 'FISCALIZED' && !oslobodjen(z) && !nikadPoslat(z);

/** Kraj poslednjeg slanja (ili najkasniji mogući, ako ga je prekinuo pad). Od njega teče mirovanje. */
export function krajSlanja(z: ZapisRacuna): number | undefined {
  const krajevi = (z.pokusajiSlanja ?? []).map((p) => (p.kraj ?? new Date(p.pocetak.getTime() + p.rokMs)).getTime());
  if (krajevi.length) return Math.max(...krajevi);
  // Stariji zapis bez pokušaja: računa se od poslednje izmene.
  return z.pokusaji > 0 && !z.nePostojiOd ? z.azuriran.getTime() : undefined;
}

export function sviRequestIdovi(z: ZapisRacuna): string[] {
  const svi = (z.pokusajiSlanja ?? []).map((p) => p.requestId);
  return svi.length ? [...new Set(svi)] : [z.requestId];
}

/**
 * Ključ jedne prodaje, nezavisan od ključa idempotentnosti. `undefined` = dokument nije prodaja
 * (kopija, predračun) ili nema porudžbinu.
 */
export function kljucProdaje(
  organizationId: string,
  zahtev: ZahtevZaRacun,
  d: { vrsta: VrstaRacuna; transakcija: Transakcija; originalId?: string },
): string | undefined {
  if (d.vrsta === 'Copy' || d.vrsta === 'Proforma' || !zahtev.porudzbina) return undefined;
  // Refundacije avansa (pri zatvaranju i povraćaj kupcu) nemaju original i dele isti ključ: isti novac.
  const izvor = d.transakcija === 'Refund' ? (d.originalId ?? null) : null;
  return `prodaja:${hesTela([organizationId, zahtev.prodavnica, zahtev.porudzbina, d.vrsta, d.transakcija, izvor, zahtev.deo ?? ''])}`;
}

/** Da li dva zahteva opisuju istu robu i iznos (ponovljen zahtev pod novim ključem). */
export function istiSadrzaj(a: ZahtevZaRacun | undefined, b: ZahtevZaRacun): boolean {
  const s = (z: ZahtevZaRacun) => kanonskiJson({ stavke: z.stavke, popust: z.popust, iznos: z.ocekivaniIznos });
  return a !== undefined && s(a) === s(b);
}

const SLOVO_VRSTE: Partial<Record<VrstaRacuna, string[]>> = {
  Normal: ['П', 'N'],
  Copy: ['К', 'C'],
  Training: ['О', 'T'],
  Advance: ['А', 'A'],
  // Proforma: ćirilično slovo nije potvrđeno (TODO(sandbox)), proverava se samo transakcija.
};
const SLOVO_TRANSAKCIJE: Record<Transakcija, string[]> = { Sale: ['П', 'S'], Refund: ['Р', 'R'] };

/** Za račun nađen kod PU: razlog zbog kog ga ne smemo prihvatiti kao svoj, ili `undefined`. */
export function zastoNijeNas(z: ZapisRacuna, mesto: FiskalnoMesto, r: RezultatPFR): string | undefined {
  if (z.ukupno !== undefined && r.ukupno !== z.ukupno) return 'iznos se ne poklapa';
  if (mesto.sistem !== 'emost') return undefined;
  // Kod V-PFR-a `signedBy` je UID V-PFR-a, a `requestedBy` naš (R-059).
  if (mesto.jid && r.requestedBy !== mesto.jid && r.signedBy !== mesto.jid) return 'UID se ne poklapa';
  const ekstenzija = r.ekstenzija ?? /(\p{L}+)\s*$/u.exec(r.brojac)?.[1] ?? '';
  const [v = '', t = ''] = [...ekstenzija];
  const vrsta = z.pripremljen?.vrsta ?? z.vrsta;
  const slova = SLOVO_VRSTE[vrsta];
  if (!SLOVO_TRANSAKCIJE[z.transakcija].includes(t) || (slova && !slova.includes(v))) return 'vrsta ili transakcija se ne poklapa';
  return undefined;
}
