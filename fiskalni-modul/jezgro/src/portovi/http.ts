/** HTTP sa mTLS-om. E-most implementira (Node https + pfx). Jezgro nikad ne ide na mrežu samo. */
export interface HttpZahtev {
  metod: 'GET' | 'POST' | 'PUT';
  url: string;
  zaglavlja: Record<string, string>;
  telo?: string;
  tls?: { pfx: Uint8Array; lozinka: string };
  timeoutMs: number;
}

export interface HttpOdgovor {
  status: number;
  zaglavlja: Record<string, string>;
  telo: string;
}

/**
 * Greška transporta. `faza` je ključna za idempotentnost:
 * pre_slanja = zahtev sigurno nije stigao do PFR-a; posle_slanja = možda jeste.
 * Obaveza adaptera: `pre_slanja` SAMO ako TLS handshake nije završen (nijedan bajt zahteva nije poslat).
 * Sve ostalo, i svaka nedoumica, je `posle_slanja`.
 */
export class HttpGreska extends Error {
  readonly faza: 'pre_slanja' | 'posle_slanja';
  readonly vrsta: 'timeout' | 'tls' | 'mreza';

  constructor(faza: 'pre_slanja' | 'posle_slanja', vrsta: 'timeout' | 'tls' | 'mreza', poruka: string) {
    super(poruka);
    this.name = 'HttpGreska';
    this.faza = faza;
    this.vrsta = vrsta;
  }
}

export interface HttpPort {
  posalji(z: HttpZahtev): Promise<HttpOdgovor>;
}
