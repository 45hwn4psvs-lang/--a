/** Ulaz (V-PFR odgovor + naši dodaci) i priprema žurnala. Žurnal se nikad ne menja. */

export type VrstaRacuna = 'Normal' | 'Proforma' | 'Copy' | 'Training' | 'Advance';
export type Transakcija = 'Sale' | 'Refund';

export const VRSTE: readonly VrstaRacuna[] = ['Normal', 'Proforma', 'Copy', 'Training', 'Advance'];
export const TRANSAKCIJE: readonly Transakcija[] = ['Sale', 'Refund'];

export interface PfrOdgovor {
  journal: string;
  verificationUrl: string;
  invoiceNumber: string;
  invoiceCounter?: string;
  invoiceCounterExtension?: string;
  sdcDateTime?: string;
}

export interface Dodaci {
  /** Ako izostane, čita se iz `invoiceCounterExtension` / `invoiceCounter`. */
  invoiceType?: VrstaRacuna;
  transactionType?: Transakcija;
  /** Linija za potpis kupca; samo Kopija Refundacija, podrazumevano `true` (R-067). */
  potpisKupca?: boolean;
  /** Polje za reklamu ispod završne linije (R-069). */
  reklama?: string;
  /** `electronic`: u HTML/PDF umesto QR koda ide hiperlink (R-071, R-155). */
  dostava?: 'printed' | 'electronic';
}

export interface Racun {
  journal: string;
  url: string;
  broj: string;
  vrsta: VrstaRacuna;
  transakcija: Transakcija;
  potpisKupca: boolean;
  reklama: string | undefined;
  elektronski: boolean;
  /** Redovi žurnala sa sopstvenim krajevima reda, pre mesta za QR/URL. */
  pre: string[];
  /** Završna linija žurnala i sve posle nje; prazno ako žurnal nema završnu liniju. */
  posle: string[];
  upozorenja: string[];
}

export const PORUKA_NIJE_FISKALNI =
  /ОВО НИЈЕ ФИСКАЛНИ РАЧУН|OVO NIJE FISKALNI RAČUN|THIS IS NOT A FISCAL (?:INVOICE|RECEIPT)/;
export const NATPIS_POTPIS = 'Потпис купца:';
export const LINIJA_POTPIS = '________________________________';

/** Oznaka brojača (ćirilica ili latinica) → vrsta i transakcija. */
const OZNAKE: Record<string, [VrstaRacuna, Transakcija]> = Object.fromEntries(
  (
    [
      ['ПП', 'PP', 'Normal', 'Sale'],
      ['ПР', 'PR', 'Normal', 'Refund'],
      ['КП', 'KP', 'Copy', 'Sale'],
      ['КР', 'KR', 'Copy', 'Refund'],
      ['РП', 'RP', 'Proforma', 'Sale'],
      ['РР', 'RR', 'Proforma', 'Refund'],
      ['ОП', 'OP', 'Training', 'Sale'],
      ['ОР', 'OR', 'Training', 'Refund'],
      ['АП', 'AP', 'Advance', 'Sale'],
      ['АР', 'AR', 'Advance', 'Refund'],
    ] as const
  ).flatMap(([cir, lat, v, t]) => [
    [cir, [v, t]],
    [lat, [v, t]],
  ]),
);

/** Redovi sa zadržanim krajem reda; `spojeno === journal`. */
export const uRedove = (tekst: string): string[] => tekst.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export const bezKraja = (red: string): string => red.replace(/\r?\n$/, '');

export function pripremi(odgovor: PfrOdgovor, dodaci: Dodaci = {}): Racun {
  for (const polje of ['journal', 'verificationUrl', 'invoiceNumber'] as const) {
    if (typeof odgovor[polje] !== 'string' || odgovor[polje].trim() === '') {
      throw new Error(`PFR odgovor nema polje ${polje}`);
    }
  }
  const url = odgovor.verificationUrl;
  if (!/^https:\/\/\S+$/.test(url) || /[^\x21-\x7e]/.test(url)) throw new Error('verificationUrl nije ispravan https URL');

  const oznaka = odgovor.invoiceCounterExtension ?? /\/\d+(\D+)$/.exec(odgovor.invoiceCounter ?? '')?.[1];
  const izPfr = oznaka === undefined ? undefined : OZNAKE[oznaka.trim()];
  const vrsta = dodaci.invoiceType ?? izPfr?.[0];
  const transakcija = dodaci.transactionType ?? izPfr?.[1];
  if (!vrsta || !VRSTE.includes(vrsta)) throw new Error(`Nepoznata vrsta računa: ${vrsta ?? oznaka ?? '(nema)'}`);
  if (!transakcija || !TRANSAKCIJE.includes(transakcija)) throw new Error(`Nepoznata transakcija: ${transakcija ?? '(nema)'}`);
  if (izPfr && (izPfr[0] !== vrsta || izPfr[1] !== transakcija)) {
    throw new Error(`Zadato ${vrsta}/${transakcija}, a PFR brojač kaže ${izPfr[0]}/${izPfr[1]}`);
  }

  const journal = odgovor.journal;
  if ((vrsta === 'Copy' || vrsta === 'Proforma' || vrsta === 'Training') && !PORUKA_NIJE_FISKALNI.test(journal)) {
    throw new Error(`Žurnal za ${vrsta} nema poruku „ОВО НИЈЕ ФИСКАЛНИ РАЧУН“`);
  }

  const redovi = uRedove(journal);
  let zavrsni = redovi.length - 1;
  while (zavrsni >= 0 && redovi[zavrsni]!.trim() === '') zavrsni--;
  const kraj = redovi[zavrsni]?.trim() ?? '';
  const imaZavrsni = kraj.startsWith('=') && /\p{L}/u.test(kraj);
  const rez = imaZavrsni ? zavrsni : redovi.length;

  const reklama = dodaci.reklama?.trim() ? dodaci.reklama.replace(/\r\n?/g, '\n') : undefined;
  const upozorenja: string[] = [];
  if (!imaZavrsni) upozorenja.push('Žurnal nema prepoznatu završnu liniju; QR/URL ide posle žurnala.');
  if (vrsta === 'Advance' && !reklama) upozorenja.push('Avansni račun bez teksta u polju za reklamu (R-069).');
  if (vrsta === 'Advance' && transakcija === 'Refund') upozorenja.push('Avans Refundacija se ne izdaje kupcu (R-068).');

  return {
    journal,
    url,
    broj: odgovor.invoiceNumber,
    vrsta,
    transakcija,
    potpisKupca: vrsta === 'Copy' && transakcija === 'Refund' && dodaci.potpisKupca !== false,
    reklama,
    elektronski: dodaci.dostava === 'electronic',
    pre: redovi.slice(0, rez),
    posle: redovi.slice(rez),
    upozorenja,
  };
}
