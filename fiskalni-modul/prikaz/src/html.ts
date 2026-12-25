import { readFileSync } from 'node:fs';
import { izaberiQr, QR_A4_MM, qrSvg } from './qr.js';
import { bezKraja, LINIJA_POTPIS, NATPIS_POTPIS, PORUKA_NIJE_FISKALNI, type Racun } from './racun.js';

export type Format = 'a4' | '58' | '80';

/** Širina ispisa termalne glave u tačkama (203 dpi): 48 mm i 72 mm. */
export const SIRINA_TACKE = { '58': 384, '80': 576 } as const;

const PUTANJA_FONTA = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';
/** Širina znaka DejaVu Sans Mono u em. */
const SIRINA_ZNAKA = 0.60205;

let font: string | undefined;
const fontBase64 = (): string =>
  (font ??= readFileSync(process.env.PRIKAZ_FONT ?? PUTANJA_FONTA).toString('base64'));

/** CR i LF idu kao entiteti da ih HTML parser ne bi normalizovao. */
const esc = (s: string): string =>
  s.replace(/[&<>"\r\n]/g, (z) => `&#${z.charCodeAt(0)};`);

/** Broj kolona: najduži red žurnala, najmanje 40. */
export const kolone = (r: Racun): number =>
  Math.max(40, ...[...r.pre, ...r.posle].map((red) => [...bezKraja(red)].length));

/** Jedan red žurnala. `textContent` elementa `.j` je tačno taj red, sa krajem reda. */
function redZurnala(red: string): string {
  const tekst = bezKraja(red);
  const eol = red.slice(tekst.length);
  const m = PORUKA_NIJE_FISKALNI.exec(tekst);
  if (!m) return `<div class="j">${esc(red)}</div>`;
  const deo = (s: string): string =>
    s === '' ? '' : `<span class="${s.trim() === '' ? 'razmak' : 'okvir'}">${esc(s)}</span>`;
  return (
    `<div class="j nf">${deo(tekst.slice(0, m.index))}<span class="poruka">${esc(m[0])}</span>` +
    `${deo(tekst.slice(m.index + m[0].length))}<span class="razmak">${esc(eol)}</span></div>`
  );
}

export function html(r: Racun, format: Format): string {
  const kol = kolone(r);
  // Jedan znak rezerve: zaokruživanje širine ne sme da prelomi red žurnala.
  const sirinaTeksta = kol + 1;
  const termalni = format !== 'a4';
  let osnova: string;
  let stil: string;
  let provera: string;

  if (termalni) {
    const sirina = SIRINA_TACKE[format];
    const px = Math.floor(sirina / (sirinaTeksta * SIRINA_ZNAKA));
    const qr = izaberiQr(r.url, sirina);
    const tiha = Math.ceil(qr.modul * 4);
    osnova = `${px}px`;
    stil =
      `body{width:${sirina}px;padding:8px 0}` +
      `.racun{width:${sirina}px;line-height:${Math.round(px * 1.25)}px}` +
      `.j,.potpis,.reklama{width:${sirinaTeksta}ch;margin-left:auto;margin-right:auto}` +
      `.poruka{line-height:${Math.round(px * 2.5)}px}` +
      `.qr{display:block;margin:${tiha}px 0 ${tiha}px ${Math.floor((sirina - qr.tacke) / 2)}px}`;
    provera = qrSvg(r.url, qr.nivo, `${qr.tacke}px`);
  } else {
    osnova = '10pt';
    stil =
      `@page{size:A4;margin:12mm}` +
      `body{padding:4mm 0}` +
      `.racun{width:${sirinaTeksta}ch;margin:0 auto;line-height:1.25}.poruka{line-height:1.25}` +
      `.qr{display:block;margin:4mm auto}` +
      `.zavrsetak{break-inside:avoid}` +
      `.provera{text-align:center;margin:1em 0}`;
    provera = r.elektronski
      ? `<div class="provera"><a href="${esc(r.url)}">Линк за проверу рачуна</a></div>`
      : qrSvg(r.url, izaberiQr(r.url, Number.MAX_SAFE_INTEGER).nivo, `${QR_A4_MM}mm`);
  }

  const dodaci =
    (r.potpisKupca ? `<div class="potpis">${NATPIS_POTPIS}<br><br>${LINIJA_POTPIS}</div>` : '') +
    (r.reklama ? `<div class="reklama">${esc(r.reklama)}</div>` : '');

  return `<!DOCTYPE html>
<html lang="sr-Cyrl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Рачун ${esc(r.broj)}</title>
<style>
@font-face{font-family:'RacunMono';src:url(data:font/ttf;base64,${fontBase64()}) format('truetype')}
*{margin:0;padding:0;box-sizing:content-box}
body{background:#fff;color:#000}
.racun{font-family:'RacunMono',monospace;font-size:${osnova};font-variant-ligatures:none;white-space:pre-wrap;overflow-wrap:anywhere}
.nf{text-align:center;text-wrap:balance}
.poruka{font-size:2em}
.razmak{font-size:0}
.potpis{margin-top:2.5em}
.reklama{margin-top:1.25em}
a{color:#00e}
${stil}
</style>
</head>
<body>
<main class="racun">${r.pre.map(redZurnala).join('')}<div class="zavrsetak">${provera}${r.posle.map(redZurnala).join('')}</div>${dodaci}</main>
</body>
</html>
`;
}
