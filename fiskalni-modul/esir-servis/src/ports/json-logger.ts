import type { Logger, Polja } from '@e-most/fiskalno-jezgro';
import { ocistiTekst, UKLONJENO } from './redakcija.js';

/** Imena polja čija vrednost se nikad ne ispisuje, ma šta bila. */
const OSETLJIVO = /pak|pac|lozink|passw|passphrase|secret|tajn|token|pfx|p12|authorization|api[_-]?key|bearer|cert/i;

export function ocisti(polja: Polja | undefined): Polja {
  const izlaz: Polja = {};
  for (const [k, v] of Object.entries(polja ?? {})) {
    // I tekst u bezazlenom polju (npr. poruka greške) može da nosi tajnu.
    izlaz[k] = OSETLJIVO.test(k) ? UKLONJENO : typeof v === 'string' ? ocistiTekst(v) : v;
  }
  return izlaz;
}

export type Pisac = (red: string) => void;

/**
 * Log u JSON redovima (jedan red = jedan događaj). Polja sa osetljivim imenom se uklanjaju.
 * Jezgro i ovaj servis ne prosleđuju tajne, a ovo je druga linija odbrane ako neko pogreši.
 */
export class JsonLogger implements Logger {
  constructor(
    private readonly pisac: Pisac = (r) => process.stdout.write(r + '\n'),
    private readonly osnova: Polja = {},
    private readonly nivoi: ReadonlySet<'info' | 'warn' | 'error'> = new Set(['info', 'warn', 'error']),
  ) {}

  private pisi(nivo: 'info' | 'warn' | 'error', poruka: string, polja?: Polja): void {
    if (!this.nivoi.has(nivo)) return;
    this.pisac(JSON.stringify({ t: new Date().toISOString(), nivo, poruka: ocistiTekst(poruka), ...this.osnova, ...ocisti(polja) }));
  }

  info(poruka: string, polja?: Polja): void {
    this.pisi('info', poruka, polja);
  }
  warn(poruka: string, polja?: Polja): void {
    this.pisi('warn', poruka, polja);
  }
  error(poruka: string, polja?: Polja): void {
    this.pisi('error', poruka, polja);
  }
}
