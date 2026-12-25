/** Čista pravila protiv dvostrukih računa: kad je prodaja slobodna, kad se sme ponovo i da li je nađen račun naš. */
import type { FiskalnoMesto } from '../domen/fiskalno-mesto.js';
import type { Transakcija, VrstaRacuna } from '../domen/tipovi.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { IdentitetPfr, PokusajSlanja, ZapisRacuna } from '../domen/zapis.js';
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

/** Pokušaji za GET; stariji zapis bez liste ima samo poslednji RequestId. */
export function pokusajiZaProveru(z: ZapisRacuna): Pick<PokusajSlanja, 'requestId' | 'identitet' | 'klasa' | 'proveriPreNovog' | 'esirBroj'>[] {
  return z.pokusajiSlanja?.length ? z.pokusajiSlanja : [{ requestId: z.requestId }];
}

export function istiIdentitet(poslato: IdentitetPfr | undefined, sada: IdentitetPfr | undefined): boolean {
  if (!poslato) return true;
  return poslato.uid === sada?.uid && poslato.url === sada?.url && (poslato.sertifikat === undefined || poslato.sertifikat === sada?.sertifikat);
}

/** Zahtev sigurno nije stigao do PFR-a (veza, TLS ili adresa): posle ispravke podešavanja ne koči ponavljanje. */
export const sigurnoNijeStiglo = (p: Pick<PokusajSlanja, 'klasa' | 'proveriPreNovog'>): boolean =>
  p.klasa === 'NIJE_POSLATO' || (p.klasa === 'SERTIFIKAT' && !p.proveriPreNovog);

/**
 * PFR je ovaj pokušaj mogao da potpiše: bez odgovora, nejasan odgovor, ili 401/403 posle slanja.
 * Takav se ne proglašava nepostojećim zato što provera ne radi.
 */
export const mogucPotpis = (p: Pick<PokusajSlanja, 'klasa' | 'proveriPreNovog'>): boolean =>
  p.klasa === undefined || p.klasa === 'ISHOD_NEPOZNAT' || (p.klasa === 'SERTIFIKAT' && p.proveriPreNovog === true);

/** Kod PU možda postoji račun za ovaj zapis (stariji zapis bez liste pokušaja: ne zna se, pa da). */
export const mozdaPotpisan = (z: ZapisRacuna): boolean => z.pokusaji > 0 && (z.pokusajiSlanja?.length ? z.pokusajiSlanja.some(mogucPotpis) : true);

/**
 * Razrešen zapis čiji raniji pokušaj PFR još može da potpiše (ili je već potpisao): posle razrešenja se
 * svi RequestId-evi proveravaju ponovo.
 */
export function trebaNaknadnuProveru(z: ZapisRacuna): boolean {
  if (z.duplikatOd !== undefined || !(z.stanje === 'FISCALIZED' || oslobodjen(z))) return false;
  return z.pokusaji > 1 || (z.stanje === 'OTKAZAN' && z.pokusaji > 0) || (z.pokusajiSlanja ?? []).some((p) => p.proveriPreNovog);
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
  // Prodavnica nije u njemu: povraćaj i zatvaranje ne moraju doći iz iste (uvezen lanac, drugi kanal).
  const povracajAvansa = d.vrsta === 'Advance' && d.transakcija === 'Refund' && d.originalId === undefined;
  // `originalId` ima i prodaja koja ispravlja dupliranu refundaciju: ona nije ista prodaja kao porudžbina.
  const izvor = d.originalId ?? null;
  const prodavnica = povracajAvansa ? null : zahtev.prodavnica;
  return `prodaja:${hesTela([organizationId, prodavnica, zahtev.porudzbina, d.vrsta, d.transakcija, izvor, zahtev.deo ?? ''])}`;
}

/** Ista porudžbina je ista i sa razmacima na krajevima ili drugim Unicode zapisom. */
export const normalizujPorudzbinu = (porudzbina: string): string => porudzbina.normalize('NFC').trim();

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

/**
 * Za račun nađen kod PU: razlog zbog kog ga ne smemo prihvatiti kao svoj, ili `undefined`. Razlika samo
 * u iznosu nije razlog: račun postoji, prihvata se uz `neslaganje_iznosa` (kao direktan odgovor).
 */
export function zastoNijeNas(z: ZapisRacuna, mesto: FiskalnoMesto, r: RezultatPFR): string | undefined {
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
