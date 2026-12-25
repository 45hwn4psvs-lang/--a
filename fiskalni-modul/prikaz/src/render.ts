import { createRequire } from 'node:module';
import { escpos, type EscPosOpcije } from './escpos.js';
import { html, SIRINA_TACKE, type Format } from './html.js';
import { pripremi, type Dodaci, type PfrOdgovor } from './racun.js';
import { tekst } from './tekst.js';

/** Deo Playwright API-ja koji koristimo; paket je unapred instaliran na mašini. */
export interface Stranica {
  setViewportSize(v: { width: number; height: number }): Promise<void>;
  setContent(html: string): Promise<void>;
  evaluate<T>(izraz: string): Promise<T>;
  screenshot(o: { fullPage: boolean }): Promise<Buffer>;
  pdf(o: { preferCSSPageSize: boolean; printBackground: boolean }): Promise<Buffer>;
  close(): Promise<void>;
}
export interface Pregledac {
  newPage(): Promise<Stranica>;
  close(): Promise<void>;
}

export async function otvoriPregledac(): Promise<Pregledac> {
  const { chromium } = createRequire(import.meta.url)('playwright') as {
    chromium: { launch(o: { args: string[] }): Promise<Pregledac> };
  };
  return chromium.launch({ args: ['--font-render-hinting=none'] });
}

export async function ucitaj(pregledac: Pregledac, sadrzaj: string, sirina: number): Promise<Stranica> {
  const stranica = await pregledac.newPage();
  await stranica.setViewportSize({ width: sirina, height: 100 });
  await stranica.setContent(sadrzaj);
  await stranica.evaluate('document.fonts.ready.then(() => true)');
  return stranica;
}

async function slika(pregledac: Pregledac, sadrzaj: string, format: Exclude<Format, 'a4'>): Promise<Buffer> {
  const stranica = await ucitaj(pregledac, sadrzaj, SIRINA_TACKE[format]);
  try {
    return await stranica.screenshot({ fullPage: true });
  } finally {
    await stranica.close();
  }
}

export interface Prikaz {
  html: string;
  pdf: Buffer;
  png58: Buffer;
  png80: Buffer;
  txt: string;
  escpos58: Buffer;
  escpos80: Buffer;
  upozorenja: string[];
}

export async function prikazi(
  odgovor: PfrOdgovor,
  dodaci: Dodaci = {},
  opcije: { pregledac?: Pregledac; escpos?: EscPosOpcije } = {},
): Promise<Prikaz> {
  const r = pripremi(odgovor, dodaci);
  const a4 = html(r, 'a4');
  const pregledac = opcije.pregledac ?? (await otvoriPregledac());
  try {
    const stranica = await ucitaj(pregledac, a4, 794);
    const pdf = await stranica.pdf({ preferCSSPageSize: true, printBackground: true });
    await stranica.close();
    return {
      html: a4,
      pdf,
      png58: await slika(pregledac, html(r, '58'), '58'),
      png80: await slika(pregledac, html(r, '80'), '80'),
      txt: tekst(r),
      escpos58: escpos(r, '58', opcije.escpos),
      escpos80: escpos(r, '80', opcije.escpos),
      upozorenja: r.upozorenja,
    };
  } finally {
    if (!opcije.pregledac) await pregledac.close();
  }
}
