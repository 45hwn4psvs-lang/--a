import type { HttpOdgovor, HttpPort, HttpZahtev } from '../portovi/http.js';

export type Odgovarac = (z: HttpZahtev) => HttpOdgovor | Error | Promise<HttpOdgovor | Error>;

/** Lažni HTTP: odgovori po redu ili po funkciji; pamti sve zahteve. Bez mreže. */
export class LazniHttp implements HttpPort {
  readonly zahtevi: HttpZahtev[] = [];
  private readonly red: Odgovarac[] = [];
  private podrazumevano: Odgovarac | undefined;

  dodaj(...odgovori: Odgovarac[]): this {
    this.red.push(...odgovori);
    return this;
  }

  uvek(o: Odgovarac): this {
    this.podrazumevano = o;
    return this;
  }

  async posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    this.zahtevi.push(z);
    const f = this.red.shift() ?? this.podrazumevano;
    if (!f) throw new Error(`LazniHttp: nema odgovora za ${z.metod} ${z.url}`);
    const r = await f(z);
    if (r instanceof Error) throw r;
    return r;
  }
}

export const json = (status: number, telo: unknown): HttpOdgovor => ({
  status,
  zaglavlja: { 'content-type': 'application/json' },
  telo: typeof telo === 'string' ? telo : JSON.stringify(telo),
});
