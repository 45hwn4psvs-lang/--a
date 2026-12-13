import type { Dogadjaj, Outbox } from '../portovi/outbox.js';

/** Outbox u memoriji; isti ključ se ne objavljuje dvaput. */
export class MemorijskiOutbox implements Outbox {
  readonly dogadjaji: Dogadjaj[] = [];
  async objavi(d: Dogadjaj): Promise<void> {
    if (this.dogadjaji.some((x) => x.kljuc === d.kljuc)) return;
    this.dogadjaji.push(structuredClone(d));
  }
}
