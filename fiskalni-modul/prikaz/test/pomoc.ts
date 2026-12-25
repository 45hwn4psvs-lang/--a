/** Izmišljeni podaci (bez stvarnih obveznika) i dekoderi za testove. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import jsQRModul from 'jsqr';
import { PNG } from 'pngjs';
import type { PfrOdgovor, Transakcija, VrstaRacuna } from '../src/index.js';

const jsQR = jsQRModul as unknown as typeof jsQRModul.default;

export function url(duzina = 848): string {
  const azbuka = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = 'https://sandbox.suf.purs.gov.rs/v/?vl=';
  for (let i = 0; s.length < duzina; i++) s += azbuka[(i * 37 + (i >> 3) * 11) % azbuka.length];
  return s;
}

export const SLUCAJEVI: { vrsta: VrstaRacuna; transakcija: Transakcija; oznaka: string; naslov: string }[] = [
  { vrsta: 'Normal', transakcija: 'Sale', oznaka: 'ПП', naslov: 'ПРОМЕТ ПРОДАЈА' },
  { vrsta: 'Normal', transakcija: 'Refund', oznaka: 'ПР', naslov: 'ПРОМЕТ РЕФУНДАЦИЈА' },
  { vrsta: 'Copy', transakcija: 'Sale', oznaka: 'КП', naslov: 'КОПИЈА ПРОДАЈА' },
  { vrsta: 'Copy', transakcija: 'Refund', oznaka: 'КР', naslov: 'КОПИЈА РЕФУНДАЦИЈА' },
  { vrsta: 'Proforma', transakcija: 'Sale', oznaka: 'РП', naslov: 'ПРЕДРАЧУН ПРОДАЈА' },
  { vrsta: 'Training', transakcija: 'Sale', oznaka: 'ОП', naslov: 'ОБУКА ПРОДАЈА' },
  { vrsta: 'Advance', transakcija: 'Sale', oznaka: 'АП', naslov: 'АВАНС ПРОДАЈА' },
];

export const nijeFiskalni = (v: VrstaRacuna): boolean => v === 'Copy' || v === 'Proforma' || v === 'Training';

export function odgovor(oznaka = 'ПП', naslov = 'ПРОМЕТ ПРОДАЈА', nf = false, duzinaUrl = 848): PfrOdgovor {
  const red = '========================================';
  const poruka = '        ОВО НИЈЕ ФИСКАЛНИ РАЧУН         ';
  const redovi = [
    nf ? '======== ОВО НИЈЕ ФИСКАЛНИ РАЧУН =======' : '============ ФИСКАЛНИ РАЧУН ============',
    'RS000000000',
    'Пример д.о.о. <&> "Ћуприја"',
    'Касир:                        Test kasir',
    `-------------${naslov}--------------`.slice(0, 40),
    'Артикли',
    red,
    'Назив   Цена         Кол.         Укупно',
    'Шећер џак / kg (Ђ)                      ',
    '       120,00          1          120,00',
    '----------------------------------------',
    'Укупан износ:                     120,00',
    ...(nf ? [red, poruka] : []),
    red,
    'ПФР време:           25.12.2026. 9:17:26',
    'ПФР број рачуна:       AAAAAAAA-BBBBBBBB-1',
    `Бројач рачуна:                     1/1${oznaka}`,
    red,
    nf ? '======== ОВО НИЈЕ ФИСКАЛНИ РАЧУН =======' : '======== КРАЈ ФИСКАЛНОГ РАЧУНА =========',
  ];
  return {
    journal: redovi.join('\r\n') + '\r\n',
    verificationUrl: url(duzinaUrl),
    invoiceNumber: 'AAAAAAAA-BBBBBBBB-1',
    invoiceCounter: `1/1${oznaka}`,
    invoiceCounterExtension: oznaka,
  };
}

/** Dekodira QR i meri stranu koda (bez tihe zone) u mm pri datom dpi. */
export function citajQr(png: Buffer, dpi = 203): { data: string; mm: [number, number] } {
  const s = PNG.sync.read(png);
  const qr = jsQR(new Uint8ClampedArray(s.data), s.width, s.height);
  if (!qr) throw new Error('QR nije pročitan');
  const { topLeftCorner: a, topRightCorner: b, bottomLeftCorner: c } = qr.location;
  const mm = (p: { x: number; y: number }): number => (Math.hypot(p.x - a.x, p.y - a.y) * 25.4) / dpi;
  return { data: qr.data, mm: [mm(b), mm(c)] };
}

export const imaAlat = (ime: string): boolean => !spawnSync(ime, ['-v']).error;

export function saPdfom<T>(pdf: Buffer, f: (putanja: string, folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'prikaz-'));
  try {
    const putanja = join(folder, 'r.pdf');
    writeFileSync(putanja, pdf);
    return f(putanja, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export const pdfTekst = (pdf: Buffer): string =>
  saPdfom(pdf, (p) => execFileSync('pdftotext', ['-layout', p, '-'], { encoding: 'utf8' }));

export const pdfStrana = (pdf: Buffer): Buffer =>
  saPdfom(pdf, (p, folder) => {
    execFileSync('pdftoppm', ['-r', '203', '-png', '-singlefile', p, join(folder, 's')]);
    return readFileSync(join(folder, 's.png'));
  });

export interface Dekodirano {
  /** Tekst: LF iz toka je kraj reda; prelomi (ESC J) ne ulaze. */
  tekst: string;
  /** Tekst ispisan duplom širinom i visinom. */
  dupli: string;
  /** Širine fizičkih redova u kolonama. */
  sirine: number[];
  font: number;
  strane: number[];
  qr: { podaci: string; modul: number } | undefined;
  raster: { sirina: number; visina: number; bitovi: Buffer } | undefined;
}

const STRANE: Record<number, string> = { 17: 'ibm866', 45: 'windows-1250', 46: 'windows-1251' };

export function dekodiraj(b: Buffer): Dekodirano {
  const d: Dekodirano = { tekst: '', dupli: '', sirine: [0], font: 0, strane: [], qr: undefined, raster: undefined };
  let dekoder = new TextDecoder('windows-1252');
  let dupli = false;
  let modul = 0;
  let i = 0;
  const sledeci = (): number => {
    const x = b[i++];
    if (x === undefined) throw new Error('Skraćen tok');
    return x;
  };
  const noviRed = (): void => {
    if (d.sirine.at(-1) !== 0) d.sirine.push(0);
  };
  while (i < b.length) {
    const x = sledeci();
    if (x === 0x1b) {
      const c = sledeci();
      if (c === 0x40) continue;
      const n = sledeci();
      if (c === 0x74) {
        d.strane.push(n);
        dekoder = new TextDecoder(STRANE[n]);
      } else if (c === 0x4d) d.font = n;
      else if (c === 0x4a) noviRed();
      else if (c !== 0x61) throw new Error(`Nepoznata ESC komanda ${c}`);
    } else if (x === 0x1c) {
      if (sledeci() !== 0x2e) throw new Error('Nepoznata FS komanda');
    } else if (x === 0x1d) {
      const c = sledeci();
      if (c === 0x21) dupli = sledeci() === 0x11;
      else if (c === 0x56) i += 2;
      else if (c === 0x28 && sledeci() === 0x6b) {
        const n = sledeci() + 256 * sledeci();
        const telo = b.subarray(i, (i += n));
        if (telo[1] === 0x43) modul = telo[2]!;
        if (telo[1] === 0x50) d.qr = { podaci: telo.subarray(3).toString('ascii'), modul };
      } else if (c === 0x76) {
        i += 2;
        const sirina = (sledeci() + 256 * sledeci()) * 8;
        const visina = sledeci() + 256 * sledeci();
        d.raster = { sirina, visina, bitovi: b.subarray(i, (i += (sirina / 8) * visina)) };
      } else throw new Error(`Nepoznata GS komanda ${c}`);
    } else if (x === 0x0a) {
      d.tekst += '\n';
      d.sirine.push(0);
    } else {
      const z = dekoder.decode(Uint8Array.of(x));
      d.tekst += z;
      if (dupli) d.dupli += z;
      d.sirine[d.sirine.length - 1]! += dupli ? 2 : 1;
    }
  }
  return d;
}
