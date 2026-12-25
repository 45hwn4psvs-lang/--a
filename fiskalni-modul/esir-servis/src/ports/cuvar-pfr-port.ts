import { createHash } from 'node:crypto';
import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';
import type { OkruzenjeMesta } from '../tenancy/api-keys.js';
import type { UrlIzSertifikata } from './pfx-sertifikat.js';
import { ocistiTekst } from './redakcija.js';

export const SANDBOX_PFR_HOST = 'vsdc.sandbox.suf.purs.gov.rs';
/** Produkcijska adresa dolazi iz sertifikata, ali samo unutar domena Poreske uprave (podmetnut .pfx ne sme da je zameni). */
const PRODUKCIJSKI_DOMEN = '.suf.purs.gov.rs';

export interface IdentitetMesta {
  okruzenje: OkruzenjeMesta;
  jid: string | undefined;
}

/** Odbijanje pre slanja: ništa nije otišlo, pa račun ostaje NOT_FISCALIZED dok se podešavanje ne ispravi. */
const odbij = (poruka: string): never => {
  throw new HttpGreska('pre_slanja', 'mreza', poruka);
};

function hostIz(tekst: string): string | undefined {
  try {
    const u = new URL(tekst);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port ? u.hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Čuvar pred HTTP portom, po prodajnom mestu. PAC i klijentski sertifikat izlaze samo:
 *  - na dozvoljen host za okruženje mesta (sandbox: tačno jedan; produkcija: host iz OID-a sertifikata),
 *  - a račun tek kad `GET /api/v3/status` na istom hostu vrati `uid` jednak JID-u mesta.
 */
export class CuvarPfrPort implements HttpPort {
  constructor(
    private readonly unutra: HttpPort,
    private readonly mesto: IdentitetMesta,
    private readonly urlIzSertifikata: UrlIzSertifikata,
    /** Potvrđeni identiteti (host, JID, sertifikat, PAK); deli se među zahtevima u procesu. */
    private readonly potvrdjeni: Set<string> = new Set(),
  ) {}

  async posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    const url = this.proveriAdresu(z);
    const jid = this.mesto.jid || odbij('prodajno mesto nema podešen JID');
    const identitet = createHash('sha256')
      .update(JSON.stringify([url.origin, jid, z.zaglavlja.PAC ?? '', z.tls?.lozinka ?? '']))
      .update(z.tls?.pfx ?? new Uint8Array())
      .digest('hex');

    if (z.metod === 'GET' && url.pathname === '/api/v3/status') {
      const o = await this.prosledi(z);
      if (o.status === 200) this.proveriUid(o, jid, identitet);
      return o;
    }
    if (!this.potvrdjeni.has(identitet)) await this.potvrdi(z, url, jid, identitet);
    return this.prosledi(z);
  }

  private proveriAdresu(z: HttpZahtev): URL {
    const host = hostIz(z.url);
    if (!host || !z.tls) return odbij('adresa PFR-a nije dozvoljena');
    if (this.mesto.okruzenje === 'sandbox') {
      if (host !== SANDBOX_PFR_HOST) return odbij('adresa PFR-a nije dozvoljena za sandbox');
    } else {
      let izSertifikata: string | undefined;
      try {
        izSertifikata = this.urlIzSertifikata(z.tls.pfx, z.tls.lozinka);
      } catch {
        return odbij('sertifikat nije moguće pročitati');
      }
      const dozvoljen = izSertifikata ? hostIz(izSertifikata) : undefined;
      if (!dozvoljen || !dozvoljen.endsWith(PRODUKCIJSKI_DOMEN) || dozvoljen.endsWith(`.sandbox${PRODUKCIJSKI_DOMEN}`) || host !== dozvoljen) {
        return odbij('adresa PFR-a nije ona iz sertifikata');
      }
    }
    return new URL(z.url);
  }

  private async potvrdi(z: HttpZahtev, url: URL, jid: string, identitet: string): Promise<void> {
    const zaglavlja = { ...z.zaglavlja };
    delete zaglavlja.RequestId;
    const status: HttpZahtev = { metod: 'GET', url: `${url.origin}/api/v3/status`, zaglavlja, timeoutMs: z.timeoutMs };
    if (z.tls) status.tls = z.tls;
    let o: HttpOdgovor;
    try {
      o = await this.prosledi(status);
    } catch (e) {
      // Račun još nije poslat, ma u kojoj fazi je pao status.
      if (e instanceof HttpGreska) throw new HttpGreska('pre_slanja', e.vrsta, e.message);
      return odbij('provera identiteta PFR-a nije uspela');
    }
    if (o.status !== 200) odbij(`provera identiteta PFR-a nije uspela (HTTP ${o.status})`);
    this.proveriUid(o, jid, identitet);
  }

  private proveriUid(o: HttpOdgovor, jid: string, identitet: string): void {
    let uid: unknown;
    try {
      uid = (JSON.parse(o.telo) as { uid?: unknown } | null)?.uid;
    } catch {
      uid = undefined;
    }
    if (uid !== jid) {
      this.potvrdjeni.delete(identitet);
      odbij('PFR uid se ne poklapa sa JID-om prodajnog mesta');
    }
    this.potvrdjeni.add(identitet);
  }

  /** Greška koja nije `HttpGreska` može nositi bilo šta u poruci; jezgro je upisuje u dnevnik, pa se čisti. */
  private async prosledi(z: HttpZahtev): Promise<HttpOdgovor> {
    try {
      return await this.unutra.posalji(z);
    } catch (e) {
      if (e instanceof HttpGreska) throw e;
      // Bez `cause`: izvorna greška nosi neočišćen sadržaj.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(ocistiTekst(e instanceof Error ? e.message : 'greška transporta'));
    }
  }
}
