import type { Logger } from '@e-most/fiskalno-jezgro';

export interface DogadjajZaIsporuku {
  id: string;
  organizationId: string;
  kljuc: string;
  vrsta: string;
  payload: unknown;
  pokusaj: number;
}

/** Kuda worker isporučuje događaje iz tabele outbox. Faza 1: samo beleži; potpisani webhook-ovi (ADR (f)) dolaze kasnije. */
export interface OutboxSink {
  dostavi(d: DogadjajZaIsporuku): Promise<void>;
}

export class LogOutboxSink implements OutboxSink {
  constructor(private readonly log: Logger) {}

  async dostavi(d: DogadjajZaIsporuku): Promise<void> {
    // Telo događaja (stavke, porudžbina) se ne loguje.
    this.log.info('outbox: događaj isporučen', { organizacija: d.organizationId, vrsta: d.vrsta, kljuc: d.kljuc });
  }
}
