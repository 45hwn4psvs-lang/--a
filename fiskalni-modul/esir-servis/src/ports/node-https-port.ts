import { Agent, globalAgent, request as httpsRequest, type AgentOptions, type RequestOptions } from 'node:https';
import { createSecureContext, rootCertificates, type SecureContext, type TLSSocket } from 'node:tls';
import { readFile } from 'node:fs/promises';
import { createHash, X509Certificate } from 'node:crypto';
import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';

const NAJVECI_ODGOVOR = 8 * 1024 * 1024;
/**
 * Koliko slobodna veza sme da čeka sledeći zahtev. Kratko: ustajala veza na POST-u znači nepoznat ishod (provera kod
 * PU), a pod opterećenjem se veze ponovo upotrebe za milisekunde.
 */
const MIRNA_VEZA_MS = 4_000;
/** Najviše identiteta (sertifikata) u kešu; dovoljno za jedan po prodajnom mestu. */
const NAJVISE_IDENTITETA = 512;

interface Veza {
  secureContext: SecureContext;
  agent: Agent;
}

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
  /** HTTPS_PROXY / NO_PROXY; podrazumevano ono što je Node preuzeo uz NODE_USE_ENV_PROXY=1 (inače direktno). */
  proxyEnv?: ProxyEnv;
  /** Koliko slobodna keep-alive veza ostaje otvorena. */
  mirnaVezaMs?: number;
}

export type ProxyEnv = Record<string, string | undefined>;

const proxyProcesa = (): ProxyEnv | undefined => (globalAgent.options as { proxyEnv?: ProxyEnv }).proxyEnv;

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
 *
 * Po identitetu (heš .pfx-a i lozinke) se jednom pravi `SecureContext` i zaseban keep-alive agent: veza jednog
 * sertifikata nikad ne služi drugom, a zamenjen sertifikat daje nov ključ, pa i nov kontekst i nove veze.
 * Na ponovo upotrebljenoj vezi svaka greška je `posle_slanja`; samo GET se tada ponavlja jednom na novoj vezi, POST nikad.
 *
 * Proxy: agent ima `proxyEnv`. Kroz proxy Node predaje socket tek POSLE rukovanja sa PFR-om (CONNECT tunel), pa se to
 * proverava pri dodeli socketa; neuspeh samog tunela ili rukovanja je `pre_slanja`.
 * Sertifikat i lozinka idu u `SecureContext`, a zaglavlja (PAC) preko `setHeader`, pa ih nema u opcijama zahteva
 * (koje Node ispisuje uz NODE_DEBUG=https).
 */
export class NodeHttpsPort implements HttpPort {
  private readonly ca: string[] | undefined;
  private readonly proxyEnv: ProxyEnv | undefined;
  private readonly mirnaVezaMs: number;
  /** Redosled unosa = redosled poslednje upotrebe (LRU). */
  private readonly veze = new Map<string, Veza>();

  constructor(opcije: NodeHttpsOpcije = {}) {
    this.ca = opcije.dodatniCa?.length ? [...rootCertificates, ...opcije.dodatniCa] : undefined;
    this.proxyEnv = opcije.proxyEnv ?? proxyProcesa();
    this.mirnaVezaMs = opcije.mirnaVezaMs ?? MIRNA_VEZA_MS;
  }

  posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    return this.pokusaj(z, z.metod === 'GET');
  }

  /** Zatvara slobodne veze (gašenje, testovi); veze sa zahtevom u toku se ne diraju. */
  zatvori(): void {
    for (const v of this.veze.values()) zatvoriSlobodne(v.agent);
    this.veze.clear();
  }

  /** Kontekst i agent identiteta; baca ako .pfx ili lozinka nisu ispravni (neuspeh se ne kešira). */
  private veza(tls: HttpZahtev['tls']): Veza {
    const kljuc = tls
      ? createHash('sha256').update(JSON.stringify(tls.lozinka)).update(tls.pfx).digest('base64')
      : 'bez-sertifikata';
    const postojeca = this.veze.get(kljuc);
    if (postojeca) {
      this.veze.delete(kljuc);
      this.veze.set(kljuc, postojeca);
      return postojeca;
    }
    const secureContext = createSecureContext({
      minVersion: 'TLSv1.2',
      ...(tls ? { pfx: Buffer.from(tls.pfx), passphrase: tls.lozinka } : {}),
      ...(this.ca ? { ca: this.ca } : {}),
    });
    const agent = new Agent({ keepAlive: true, timeout: this.mirnaVezaMs, ...(this.proxyEnv ? { proxyEnv: this.proxyEnv } : {}) } as AgentOptions);
    const nova = { secureContext, agent };
    this.veze.set(kljuc, nova);
    const najstarija = this.veze.size > NAJVISE_IDENTITETA ? this.veze.entries().next().value : undefined;
    if (najstarija) {
      this.veze.delete(najstarija[0]);
      zatvoriSlobodne(najstarija[1].agent);
    }
    return nova;
  }

  private pokusaj(z: HttpZahtev, smeJosJednom: boolean): Promise<HttpOdgovor> {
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

      // Pre veze: neispravan .pfx/lozinka mora da padne ovde (kroz tunel bi bacio van ovog Promise-a i oborio proces).
      let veza: Veza;
      try {
        veza = this.veza(z.tls);
      } catch (e) {
        // Poruka izvorne greške se ne prenosi.
        const proxy = e && typeof e === 'object' && 'code' in e && String((e as { code: unknown }).code).startsWith('ERR_PROXY');
        reject(
          proxy
            ? new HttpGreska('pre_slanja', 'mreza', 'neispravno podešavanje proxy-ja')
            : new HttpGreska('pre_slanja', 'tls', 'klijentski sertifikat nije moguće učitati'),
        );
        return;
      }
      const { agent, secureContext } = veza;
      const opcije: RequestOptions & { secureContext: SecureContext } = {
        method: z.metod,
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        agent,
        secureContext,
        // Ograničava i uspostavljanje CONNECT tunela.
        timeout: z.timeoutMs,
      };

      let uspostavljen = false;
      let zavrseno = false;
      const rok: { tajmer?: NodeJS.Timeout } = {};
      let req: ReturnType<typeof httpsRequest>;
      // Ponovo upotrebljena veza je već uspostavljena: zahtev je možda stigao.
      const faza = (): 'pre_slanja' | 'posle_slanja' => (uspostavljen || req.reusedSocket ? 'posle_slanja' : 'pre_slanja');
      const gotovo = (posao: () => void): void => {
        if (zavrseno) return;
        zavrseno = true;
        if (rok.tajmer) clearTimeout(rok.tajmer);
        posao();
      };
      const neuspeh = (e: unknown): void => {
        const kod = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '';
        // Server je zatvorio trajnu vezu baš kad smo je upotrebili: čitanje se bezbedno ponavlja na novoj.
        if (!zavrseno && smeJosJednom && req.reusedSocket && !uspeoOdgovor && (kod === 'ECONNRESET' || kod === 'EPIPE')) {
          gotovo(() => void this.pokusaj(z, false).then(resolve, reject));
          return;
        }
        gotovo(() => reject(e instanceof HttpGreska ? e : klasifikuj(e, faza())));
      };
      let uspeoOdgovor = false;

      try {
        req = httpsRequest(opcije, (res) => {
          uspostavljen = true;
          uspeoOdgovor = true;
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
        for (const [ime, vrednost] of Object.entries(z.zaglavlja)) req.setHeader(ime, vrednost);
        if (telo) req.setHeader('Content-Length', String(telo.length));
      } catch {
        // npr. nedozvoljen znak u zaglavlju: ništa nije poslato, a vrednost se ne prenosi u poruku.
        reject(new HttpGreska('pre_slanja', 'mreza', 'zahtev nije moguće sastaviti'));
        return;
      }
      req.on('socket', (s) => {
        // Kroz proxy socket stiže sa već završenim rukovanjem ('secureConnect' više neće doći); direktno još ne.
        if ((s as TLSSocket).getFinished?.() !== undefined) uspostavljen = true;
        else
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

function zatvoriSlobodne(agent: Agent): void {
  for (const lista of Object.values(agent.freeSockets)) for (const socket of lista ?? []) socket.destroy();
}

function klasifikuj(e: unknown, faza: 'pre_slanja' | 'posle_slanja'): HttpGreska {
  const kod = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '';
  const poruka = e instanceof Error ? e.message : '';
  if (kod === 'ERR_PROXY_TUNNEL') {
    const p = e as { statusCode?: number; proxyTunnelTimeout?: number };
    // Poruka izvorne greške sadrži adresu proxy-ja, pa se ne prenosi.
    return new HttpGreska(faza, p.proxyTunnelTimeout ? 'timeout' : 'mreza', `proxy tunel nije uspostavljen${p.statusCode ? ` (${p.statusCode})` : ''}`);
  }
  if (TLS_KODOVI.has(kod) || kod.startsWith('ERR_TLS') || kod.startsWith('ERR_SSL') || /alert|handshake|certificate|ssl/i.test(poruka)) {
    return new HttpGreska(faza, 'tls', `TLS greška${kod ? ` (${kod})` : ''}`);
  }
  if (kod === 'ETIMEDOUT' || kod === 'ESOCKETTIMEDOUT') return new HttpGreska(faza, 'timeout', 'rok za vezu je istekao');
  if (MREZNI.has(kod)) return new HttpGreska(faza, 'mreza', `mrežna greška (${kod})`);
  return new HttpGreska(faza, 'mreza', `mrežna greška${kod ? ` (${kod})` : ''}`);
}
