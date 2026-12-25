import { request as httpsRequest, type RequestOptions } from 'node:https';
import { rootCertificates } from 'node:tls';
import { readFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';

const NAJVECI_ODGOVOR = 8 * 1024 * 1024;

const MREZNI = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT']);
const TLS_KODOVI = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'HOSTNAME_MISMATCH',
]);

export interface NodeHttpsOpcije {
  /** Dodatni korenski sertifikati (PEM), pored sistemskih; npr. CA sandbox-a Poreske uprave. */
  dodatniCa?: string[];
}

/** Učitava CA sertifikat iz fajla: PEM ili DER (.cer) → PEM. */
export async function ucitajCa(putanja: string): Promise<string> {
  const bajtovi = await readFile(putanja);
  const tekst = bajtovi.toString('utf8');
  if (tekst.includes('-----BEGIN CERTIFICATE-----')) return tekst;
  return new X509Certificate(bajtovi).toString();
}

/**
 * HTTP port nad `node:https`: mTLS sa klijentskim .pfx + lozinka, zaglavlja se šalju netaknuta (PAC dolazi iz konektora),
 * ukupan rok `timeoutMs`. Greške nose fazu koja je ključna za idempotentnost:
 *  - pre_slanja: veza nije ni uspostavljena (DNS, odbijena veza, rok pri povezivanju, neispravan/odbijen TLS), zahtev
 *    sigurno nije stigao;
 *  - posle_slanja: TLS je uspostavljen, pa je zahtev možda stigao (prekid, rok, reset).
 * Poruke grešaka ne sadrže zaglavlja, telo ni putanje sertifikata.
 */
export class NodeHttpsPort implements HttpPort {
  private readonly ca: string[] | undefined;

  constructor(opcije: NodeHttpsOpcije = {}) {
    this.ca = opcije.dodatniCa?.length ? [...rootCertificates, ...opcije.dodatniCa] : undefined;
  }

  posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    return new Promise<HttpOdgovor>((resolve, reject) => {
      let url: URL;
      try {
        url = new URL(z.url);
      } catch {
        reject(new HttpGreska('pre_slanja', 'mreza', 'neispravan URL'));
        return;
      }
      if (url.protocol !== 'https:') {
        reject(new HttpGreska('pre_slanja', 'tls', 'dozvoljen je samo https'));
        return;
      }
      const telo = z.telo === undefined ? undefined : Buffer.from(z.telo, 'utf8');
      const zaglavlja: Record<string, string> = { ...z.zaglavlja };
      if (telo) zaglavlja['Content-Length'] = String(telo.length);
      const opcije: RequestOptions = {
        method: z.metod,
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        headers: zaglavlja,
        agent: false,
        minVersion: 'TLSv1.2',
      };
      if (z.tls) {
        opcije.pfx = Buffer.from(z.tls.pfx);
        opcije.passphrase = z.tls.lozinka;
      }
      if (this.ca) opcije.ca = this.ca;

      let uspostavljen = false;
      let zavrseno = false;
      const rok: { tajmer?: NodeJS.Timeout } = {};
      const faza = (): 'pre_slanja' | 'posle_slanja' => (uspostavljen ? 'posle_slanja' : 'pre_slanja');
      const gotovo = (posao: () => void): void => {
        if (zavrseno) return;
        zavrseno = true;
        if (rok.tajmer) clearTimeout(rok.tajmer);
        posao();
      };
      const neuspeh = (e: unknown): void => {
        gotovo(() => reject(e instanceof HttpGreska ? e : klasifikuj(e, faza())));
      };

      let req: ReturnType<typeof httpsRequest>;
      try {
        req = httpsRequest(opcije, (res) => {
          const delovi: Buffer[] = [];
          let velicina = 0;
          res.on('data', (d: Buffer) => {
            velicina += d.length;
            if (velicina > NAJVECI_ODGOVOR) {
              req.destroy();
              neuspeh(new HttpGreska('posle_slanja', 'mreza', 'odgovor je prevelik'));
              return;
            }
            delovi.push(d);
          });
          res.on('error', neuspeh);
          res.on('aborted', () => neuspeh(new HttpGreska('posle_slanja', 'mreza', 'odgovor je prekinut')));
          res.on('end', () => {
            gotovo(() => {
              const odgovor: HttpOdgovor = {
                status: res.statusCode ?? 0,
                zaglavlja: Object.fromEntries(
                  Object.entries(res.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v.join(', ') : (v ?? '')]),
                ),
                telo: Buffer.concat(delovi).toString('utf8'),
              };
              resolve(odgovor);
            });
          });
        });
      } catch {
        // Neispravan .pfx ili lozinka bacaju pri pravljenju konteksta; poruka izvorne greške se ne prenosi.
        reject(new HttpGreska('pre_slanja', 'tls', 'klijentski sertifikat nije moguće učitati'));
        return;
      }
      req.on('socket', (s) => {
        s.once('secureConnect', () => {
          uspostavljen = true;
        });
      });
      req.on('error', neuspeh);
      rok.tajmer = setTimeout(() => {
        const f = faza();
        req.destroy();
        neuspeh(new HttpGreska(f, 'timeout', 'rok za odgovor je istekao'));
      }, z.timeoutMs);
      req.end(telo);
    });
  }
}

function klasifikuj(e: unknown, faza: 'pre_slanja' | 'posle_slanja'): HttpGreska {
  const kod = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '';
  const poruka = e instanceof Error ? e.message : '';
  if (TLS_KODOVI.has(kod) || kod.startsWith('ERR_TLS') || kod.startsWith('ERR_SSL') || /alert|handshake|certificate|ssl/i.test(poruka)) {
    return new HttpGreska(faza, 'tls', `TLS greška${kod ? ` (${kod})` : ''}`);
  }
  if (kod === 'ETIMEDOUT' || kod === 'ESOCKETTIMEDOUT') return new HttpGreska(faza, 'timeout', 'rok za vezu je istekao');
  if (MREZNI.has(kod)) return new HttpGreska(faza, 'mreza', `mrežna greška (${kod})`);
  return new HttpGreska(faza, 'mreza', `mrežna greška${kod ? ` (${kod})` : ''}`);
}
