import { createHash } from 'node:crypto';
import { Socket } from 'node:net';
import { createSecureContext, TLSSocket } from 'node:tls';

/** Ekstenzija sertifikata sa adresom V-PFR-a (R-125). */
export const OID_VPFR_URL = '1.3.6.1.4.1.49952.5.8.7';

export type UrlIzSertifikata = (pfx: Uint8Array, lozinka: string) => string | undefined;

interface Tlv {
  tag: number;
  od: number;
  kraj: number;
}

function citaj(b: Buffer, i: number): Tlv {
  const tag = b[i];
  let duzina = b[i + 1];
  if (tag === undefined || duzina === undefined) throw new Error('neispravan DER');
  let od = i + 2;
  if (duzina & 0x80) {
    const n = duzina & 0x7f;
    if (n < 1 || n > 4) throw new Error('neispravan DER');
    duzina = 0;
    for (let k = 0; k < n; k++) duzina = duzina * 256 + (b[od + k] ?? 0);
    od += n;
  }
  if (od + duzina > b.length) throw new Error('neispravan DER');
  return { tag, od, kraj: od + duzina };
}

function deca(b: Buffer, roditelj: Tlv): Tlv[] {
  const lista: Tlv[] = [];
  for (let i = roditelj.od; i < roditelj.kraj; ) {
    const t = citaj(b, i);
    lista.push(t);
    i = t.kraj;
  }
  return lista;
}

function oid(b: Buffer): string {
  const brojevi: number[] = [];
  let v = 0;
  for (const bajt of b) {
    v = v * 128 + (bajt & 0x7f);
    if (!(bajt & 0x80)) {
      brojevi.push(v);
      v = 0;
    }
  }
  const prvi = brojevi.shift() ?? 0;
  const x = Math.min(2, Math.floor(prvi / 40));
  return [x, prvi - 40 * x, ...brojevi].join('.');
}

/** Vrednost ekstenzije iz X.509 (DER) kao tekst; vrednost može biti DER string ili goli bajtovi. */
export function vrednostEkstenzije(der: Buffer, trazeni: string): string | undefined {
  const tbs = deca(der, citaj(der, 0))[0];
  const omot = tbs && deca(der, tbs).find((t) => t.tag === 0xa3);
  const niz = omot && deca(der, omot)[0];
  if (!niz) return undefined;
  for (const ekstenzija of deca(der, niz)) {
    const delovi = deca(der, ekstenzija);
    const ime = delovi[0];
    const vrednost = delovi.at(-1);
    if (!ime || !vrednost || ime.tag !== 0x06 || oid(der.subarray(ime.od, ime.kraj)) !== trazeni) continue;
    const sadrzaj = der.subarray(vrednost.od, vrednost.kraj);
    // UTF8String, PrintableString, IA5String
    if ([0x0c, 0x13, 0x16].includes(sadrzaj[0] ?? 0)) {
      const t = citaj(sadrzaj, 0);
      if (t.kraj === sadrzaj.length) return sadrzaj.subarray(t.od, t.kraj).toString('utf8');
    }
    return sadrzaj.toString('utf8');
  }
  return undefined;
}

const NAJVISE_SERTIFIKATA = 512;
const procitani = new Map<string, string | undefined>();

function procitajUrl(pfx: Uint8Array, lozinka: string): string | undefined {
  const secureContext = createSecureContext({ pfx: Buffer.from(pfx), passphrase: lozinka });
  const socket = new TLSSocket(new Socket(), { secureContext });
  try {
    const sertifikat = socket.getCertificate() as { raw?: Buffer } | null;
    return sertifikat?.raw ? vrednostEkstenzije(sertifikat.raw, OID_VPFR_URL) : undefined;
  } finally {
    socket.destroy();
  }
}

/**
 * Adresa V-PFR-a iz klijentskog sertifikata u .pfx fajlu; `undefined` ako je sertifikat nema. Čita se jednom po
 * sertifikatu (ključ je heš .pfx-a i lozinke, pa zamena sertifikata čita ponovo); čuvar je zove pri svakom pozivu.
 */
export const vpfrUrlIzSertifikata: UrlIzSertifikata = (pfx, lozinka) => {
  const kljuc = createHash('sha256').update(JSON.stringify(lozinka)).update(pfx).digest('base64');
  if (procitani.has(kljuc)) return procitani.get(kljuc);
  const url = procitajUrl(pfx, lozinka);
  if (procitani.size >= NAJVISE_SERTIFIKATA) procitani.clear();
  procitani.set(kljuc, url);
  return url;
};
