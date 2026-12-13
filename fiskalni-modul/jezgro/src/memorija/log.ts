import type { Logger, Polja } from '../portovi/log.js';

export class MemorijskiLog implements Logger {
  readonly zapisi: { nivo: 'info' | 'warn' | 'error'; poruka: string; polja?: Polja }[] = [];
  info(poruka: string, polja?: Polja): void {
    this.zapisi.push(polja ? { nivo: 'info', poruka, polja } : { nivo: 'info', poruka });
  }
  warn(poruka: string, polja?: Polja): void {
    this.zapisi.push(polja ? { nivo: 'warn', poruka, polja } : { nivo: 'warn', poruka });
  }
  error(poruka: string, polja?: Polja): void {
    this.zapisi.push(polja ? { nivo: 'error', poruka, polja } : { nivo: 'error', poruka });
  }
  kaoTekst(): string {
    return JSON.stringify(this.zapisi);
  }
}
