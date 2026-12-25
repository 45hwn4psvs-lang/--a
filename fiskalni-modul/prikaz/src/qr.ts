import QRCode from 'qrcode';

export const DPI = 203;
export const QR_MIN_MM = 40;
export const QR_MAX_MM = 50;
export const QR_A4_MM = 45;

export type Nivo = 'L' | 'M' | 'Q' | 'H';

export const tackeUMm = (tacke: number): number => (tacke * 25.4) / DPI;

export interface QrMatrica {
  moduli: number;
  crno(red: number, kolona: number): boolean;
}

/** Uvek bajt režim: verzija je tada ista ili veća od one koju bi izabrao štampač. */
export function matrica(url: string, nivo: Nivo): QrMatrica {
  const qr = QRCode.create([{ data: Buffer.from(url, 'utf8'), mode: 'byte' }], { errorCorrectionLevel: nivo });
  const { size } = qr.modules;
  return { moduli: size, crno: (r, k) => qr.modules.get(r, k) === 1 };
}

export interface IzborQr {
  nivo: Nivo;
  /** Veličina modula u tačkama; ceo broj, osim u rezervnom slučaju (`ceoModul: false`). */
  modul: number;
  moduli: number;
  tacke: number;
  ceoModul: boolean;
}

/**
 * Bira nivo korekcije i celu veličinu modula tako da QR bude 40–50 mm i stane u `sirina` tačaka.
 * Prednost: veći modul, pa jača korekcija. H se ne koristi (gust kod bez potrebe).
 */
export function izaberiQr(url: string, sirina: number): IzborQr {
  const min = Math.ceil((QR_MIN_MM / 25.4) * DPI);
  const max = Math.min(sirina, Math.floor((QR_MAX_MM / 25.4) * DPI));
  let najbolji: IzborQr | undefined;
  for (const nivo of ['Q', 'M', 'L'] as const) {
    let moduli: number;
    try {
      moduli = matrica(url, nivo).moduli;
    } catch {
      continue; // predugačak URL za ovaj nivo
    }
    for (let modul = 16; modul >= 2; modul--) {
      const tacke = moduli * modul;
      if (tacke >= min && tacke <= max && (!najbolji || modul > najbolji.modul)) {
        najbolji = { nivo, modul, moduli, tacke, ceoModul: true };
      }
    }
  }
  if (najbolji) return najbolji;
  const moduli = matrica(url, 'L').moduli;
  const tacke = Math.min(max, Math.round((QR_A4_MM / 25.4) * DPI));
  return { nivo: 'L', modul: tacke / moduli, moduli, tacke, ceoModul: false };
}

/** SVG bez tihe zone (nju daje okolni prostor); `strana` je CSS dužina. */
export function qrSvg(url: string, nivo: Nivo, strana: string): string {
  const m = matrica(url, nivo);
  let d = '';
  for (let r = 0; r < m.moduli; r++) {
    for (let k = 0; k < m.moduli; k++) if (m.crno(r, k)) d += `M${k} ${r}h1v1h-1z`;
  }
  return (
    `<svg class="qr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.moduli} ${m.moduli}" ` +
    `shape-rendering="crispEdges" role="img" aria-label="QR код за проверу рачуна" ` +
    `style="width:${strana};height:${strana}"><path fill="#000" d="${d}"/></svg>`
  );
}
