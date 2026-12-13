import { createHash } from 'node:crypto';
import { FiskalnaGreska } from '../domen/greske.js';

/** JSON sa sortiranim ključevima; datumi kao ISO; `undefined` se izostavlja. Isto telo → isti tekst. */
export function kanonskiJson(v: unknown): string {
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (typeof v === 'bigint') return JSON.stringify(v.toString());
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : kanonskiJson(x))).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const delovi = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + kanonskiJson(o[k]));
    return '{' + delovi.join(',') + '}';
  }
  return JSON.stringify(v);
}

/** Heš tela zahteva: služi da isti ključ sa drugim telom bude odbijen. */
export function hesTela(v: unknown): string {
  return createHash('sha256').update(kanonskiJson(v)).digest('hex');
}

/**
 * Jedan posao po ključu u ovom procesu: drugi pozivi istim ključem čekaju isti `Promise`.
 * Između procesa štiti `Skladiste.rezervisiKljuc`.
 */
export class PosloviUToku {
  private readonly mapa = new Map<string, { hes: string; p: Promise<unknown> }>();

  /** Mora se pozvati pre prvog `await` u pozivaocu, da bi provera i upis bili u istom koraku. */
  pokreni<T>(kljuc: string, hes: string, posao: () => Promise<T>): Promise<T> {
    const postojeci = this.mapa.get(kljuc);
    if (postojeci) {
      if (postojeci.hes !== hes) {
        return Promise.reject(new FiskalnaGreska('KLJUC_DRUGO_TELO', 'Isti ključ je već upotrebljen za drugi zahtev.', { kljuc }));
      }
      return postojeci.p as Promise<T>;
    }
    const p = Promise.resolve()
      .then(posao)
      .finally(() => this.mapa.delete(kljuc));
    this.mapa.set(kljuc, { hes, p });
    return p;
  }
}

/** Poslovi sa istim ključem idu jedan za drugim (npr. refundacije istog originala). */
export class Brava {
  private readonly repovi = new Map<string, Promise<unknown>>();

  uRedu<T>(kljuc: string, posao: () => Promise<T>): Promise<T> {
    const pre = this.repovi.get(kljuc) ?? Promise.resolve();
    const p = pre.then(posao, posao);
    const kraj = p.then(
      () => undefined,
      () => undefined,
    );
    this.repovi.set(kljuc, kraj);
    void kraj.then(() => {
      if (this.repovi.get(kljuc) === kraj) this.repovi.delete(kljuc);
    });
    return p;
  }
}
