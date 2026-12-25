/**
 * ESC/POS za Epson-kompatibilne termalne štampače.
 * Protokol ispisa: LF = kraj reda teksta; ESC J n = samo pomeranje papira (prelom zbog širine ili razmak),
 * pa se tekst iz toka može vratiti bez izmene.
 * UNVERIFIED na fizičkom štampaču: brojevi kodnih strana i verzija QR koda koju bira firmware.
 */
import { izaberiQr, matrica, type IzborQr } from './qr.js';
import { bezKraja, LINIJA_POTPIS, NATPIS_POTPIS, PORUKA_NIJE_FISKALNI, type Racun } from './racun.js';
import { SIRINA_TACKE } from './html.js';

export type Papir = '58' | '80';
export type KodnaStrana = 'cp1251' | 'cp1250' | 'cp866';

export interface EscPosOpcije {
  /** Glavna kodna strana; znakovi kojih u njoj nema prebacuju se na cp1251/cp1250. */
  kodnaStrana?: KodnaStrana;
  /** Brojevi za `ESC t n` (podrazumevano Epson); klonovi često koriste druge. */
  brojeviStrana?: Partial<Record<KodnaStrana, number>>;
  /** Font A (12x24) ili B (9x17). Na 58 mm A daje 32 kolone, B 42; na 80 mm A daje 48. */
  font?: 'A' | 'B';
  /** Sečenje papira na kraju. */
  secenje?: boolean;
}

const EPSON: Record<KodnaStrana, number> = { cp1251: 46, cp1250: 45, cp866: 17 };
const DEKODER: Record<KodnaStrana, string> = { cp1251: 'windows-1251', cp1250: 'windows-1250', cp866: 'ibm866' };

const tabele = new Map<KodnaStrana, Map<string, number>>();
function tabela(strana: KodnaStrana): Map<string, number> {
  let t = tabele.get(strana);
  if (!t) {
    const dekoder = new TextDecoder(DEKODER[strana]);
    t = new Map();
    for (let b = 0x80; b <= 0xff; b++) t.set(dekoder.decode(Uint8Array.of(b)), b);
    t.delete('�');
    tabele.set(strana, t);
  }
  return t;
}

const KOLONE: Record<Papir, Record<'A' | 'B', number>> = { '58': { A: 32, B: 42 }, '80': { A: 48, B: 64 } };
/** Visina duplog reda u tačkama, za prelom. */
const VISINA: Record<'A' | 'B', number> = { A: 48, B: 34 };

interface Deo {
  tekst: string;
  dupli: boolean;
}

/** Prelom na granici reči; spajanjem svih delova dobija se polazni tekst. */
function prelomi(delovi: Deo[], sirina: number): Deo[][] {
  const redovi: Deo[][] = [[]];
  let zauzeto = 0;
  const noviRed = (): void => {
    redovi.push([]);
    zauzeto = 0;
  };
  for (const { tekst, dupli } of delovi) {
    const k = dupli ? 2 : 1;
    for (const rec of tekst.match(/ *[^ ]+ *| +/g) ?? []) {
      if (zauzeto > 0 && zauzeto + [...rec.trimEnd()].length * k > sirina) noviRed();
      const ostatak = [...rec];
      while (ostatak.length > 0) {
        const mesta = Math.floor((sirina - zauzeto) / k);
        if (mesta === 0) {
          noviRed();
          continue;
        }
        const komad = ostatak.splice(0, mesta);
        redovi.at(-1)!.push({ tekst: komad.join(''), dupli });
        zauzeto += komad.length * k;
      }
    }
  }
  return redovi;
}

function delovi(red: string): Deo[] {
  const m = PORUKA_NIJE_FISKALNI.exec(red);
  if (!m) return [{ tekst: red, dupli: false }];
  return [
    { tekst: red.slice(0, m.index), dupli: false },
    { tekst: m[0], dupli: true },
    { tekst: red.slice(m.index + m[0].length), dupli: false },
  ].filter((d) => d.tekst !== '');
}

const ESC = 0x1b;
const GS = 0x1d;

export function qrZaPapir(url: string, papir: Papir): IzborQr {
  return izaberiQr(url, SIRINA_TACKE[papir]);
}

export function escpos(r: Racun, papir: Papir, opcije: EscPosOpcije = {}): Buffer {
  const glavna = opcije.kodnaStrana ?? 'cp1251';
  const brojevi = { ...EPSON, ...opcije.brojeviStrana };
  const sirinaReda = Math.max(...[...r.pre, ...r.posle].map((x) => [...bezKraja(x)].length));
  // Font A kad žurnal staje u red; inače B (žurnal od 40 znakova ne staje u 32 kolone na 58 mm).
  const font = opcije.font ?? (sirinaReda <= KOLONE[papir].A ? 'A' : 'B');
  const kolone = KOLONE[papir][font];

  const izlaz: number[] = [];
  const komanda = (...b: number[]): void => void izlaz.push(...b);
  let strana = glavna;
  const izaberiStranu = (s: KodnaStrana): void => {
    strana = s;
    komanda(ESC, 0x74, brojevi[s]);
  };

  const pisi = (s: string): void => {
    for (const z of s) {
      const kod = z.codePointAt(0)!;
      if (kod === 0x09 || (kod >= 0x20 && kod < 0x7f)) {
        izlaz.push(kod);
        continue;
      }
      let b = tabela(strana).get(z);
      if (b === undefined) {
        const druga = [glavna, 'cp1251', 'cp1250'].find((x) => tabela(x as KodnaStrana).has(z)) as KodnaStrana | undefined;
        if (!druga || kod < 0xa0) {
          throw new Error(`Znak U+${kod.toString(16).padStart(4, '0').toUpperCase()} ne postoji u kodnim stranama štampača`);
        }
        izaberiStranu(druga);
        b = tabela(druga).get(z)!;
      }
      izlaz.push(b);
    }
  };

  const red = (tekstReda: string): void => {
    const prelomljeno = prelomi(delovi(tekstReda), kolone);
    prelomljeno.forEach((komadi, i) => {
      let dupli = false;
      for (const k of komadi) {
        if (k.dupli !== dupli) komanda(GS, 0x21, k.dupli ? 0x11 : 0x00);
        dupli = k.dupli;
        pisi(k.tekst);
      }
      // LF samo posle poslednjeg dela; ostalo je prelom bez novog reda u tekstu.
      if (i === prelomljeno.length - 1) komanda(0x0a);
      else komanda(ESC, 0x4a, komadi.some((k) => k.dupli) ? VISINA[font] : VISINA[font] / 2);
      if (dupli) komanda(GS, 0x21, 0x00);
    });
  };

  const stampajQr = (): void => {
    const qr = qrZaPapir(r.url, papir);
    const tiha = Math.max(24, Math.ceil(qr.modul * 4));
    komanda(ESC, 0x4a, tiha, ESC, 0x61, 1);
    if (qr.ceoModul) {
      const podaci = Buffer.from(r.url, 'ascii');
      const n = podaci.length + 3;
      komanda(GS, 0x28, 0x6b, 4, 0, 0x31, 0x41, 50, 0); // model 2
      komanda(GS, 0x28, 0x6b, 3, 0, 0x31, 0x43, qr.modul);
      komanda(GS, 0x28, 0x6b, 3, 0, 0x31, 0x45, { L: 48, M: 49, Q: 50, H: 51 }[qr.nivo]);
      komanda(GS, 0x28, 0x6b, n & 0xff, n >> 8, 0x31, 0x50, 0x30, ...podaci);
      komanda(GS, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);
    } else {
      rasterQr(qr);
    }
    komanda(ESC, 0x61, 0, ESC, 0x4a, tiha);
  };

  /** Rezerva kad nijedna cela veličina modula ne daje 40–50 mm: slika (GS v 0). */
  const rasterQr = (qr: IzborQr): void => {
    const m = matrica(r.url, qr.nivo);
    const bajtova = Math.ceil(qr.tacke / 8);
    komanda(GS, 0x76, 0x30, 0, bajtova & 0xff, bajtova >> 8, qr.tacke & 0xff, qr.tacke >> 8);
    const modul = (t: number): number => Math.floor((t * m.moduli) / qr.tacke);
    for (let y = 0; y < qr.tacke; y++) {
      const linija = new Array<number>(bajtova).fill(0);
      for (let x = 0; x < qr.tacke; x++) if (m.crno(modul(y), modul(x))) linija[x >> 3]! |= 0x80 >> (x & 7);
      izlaz.push(...linija);
    }
  };

  komanda(ESC, 0x40, 0x1c, 0x2e); // reset; isključi dvobajtni (kineski) režim na klonovima
  izaberiStranu(glavna);
  komanda(ESC, 0x4d, font === 'A' ? 0 : 1);

  r.pre.map(bezKraja).forEach(red);
  stampajQr();
  r.posle.map(bezKraja).forEach(red);
  if (r.potpisKupca) ['', NATPIS_POTPIS, '', '', LINIJA_POTPIS].forEach(red);
  if (r.reklama) ['', ...r.reklama.split('\n')].forEach(red);

  komanda(ESC, 0x4a, 120);
  if (opcije.secenje ?? true) komanda(GS, 0x56, 66, 0);
  return Buffer.from(izlaz);
}
