import type { MinimaxMesto } from '../domen/fiskalno-mesto.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { IshodMinimaxa, IzdatUMinimaxu, MinimaxPort, ProveraUMinimaxu } from '../portovi/minimax.js';

/** Lažni Minimax: pamti pozive; podrazumevano „izdaje“ sa rastućim brojem. */
export class LazniMinimax implements MinimaxPort {
  readonly pozivi: { mesto: string; requestId: string; zahtev: ZahtevZaRacun }[] = [];
  readonly izdati = new Map<string, IzdatUMinimaxu>();
  private readonly red: (() => IshodMinimaxa)[] = [];
  private broj = 500;

  dodaj(...odgovori: (() => IshodMinimaxa)[]): this {
    this.red.push(...odgovori);
    return this;
  }

  async izdaj(mesto: MinimaxMesto, zahtev: ZahtevZaRacun, requestId: string): Promise<IshodMinimaxa> {
    this.pozivi.push({ mesto: mesto.id, requestId, zahtev });
    const f = this.red.shift();
    if (f) return f();
    this.broj++;
    const racun: IzdatUMinimaxu = {
      pfrBroj: `MM00MM00-MM00MM00-${this.broj}`,
      vreme: zahtev.vremeOdluke,
      ukupno: zahtev.ocekivaniIznos,
      brojUMinimaxu: `MX-${this.broj}`,
    };
    this.izdati.set(requestId, racun);
    return { klasa: 'IZDAT', racun };
  }

  async proveri(_mesto: MinimaxMesto, requestId: string): Promise<ProveraUMinimaxu> {
    const r = this.izdati.get(requestId);
    return r ? { klasa: 'NADJEN', racun: r } : { klasa: 'NE_POSTOJI' };
  }

  async status(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
}
