import type { Clock } from '../portovi/sat.js';

/** Sat koji se pomera ručno. */
export class PomerljiviSat implements Clock {
  private t: number;
  constructor(pocetak: Date | string) {
    this.t = new Date(pocetak).getTime();
  }
  sad(): Date {
    return new Date(this.t);
  }
  pomeri(ms: number): this {
    this.t += ms;
    return this;
  }
  postavi(d: Date | string): this {
    this.t = new Date(d).getTime();
    return this;
  }
}
