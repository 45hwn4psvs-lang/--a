import type { SecretStore, TajneMesta } from '../portovi/tajne.js';

export class MemorijskeTajne implements SecretStore {
  private readonly mapa = new Map<string, TajneMesta>();

  postavi(ref: string, t: TajneMesta): this {
    this.mapa.set(ref, t);
    return this;
  }

  async procitaj(ref: string): Promise<TajneMesta> {
    const t = this.mapa.get(ref);
    if (!t) throw new Error(`nema tajne za ${ref}`);
    return t;
  }
}
