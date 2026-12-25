import { Inject, Injectable, Module, type BeforeApplicationShutdown, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import type { Clock, Logger } from '@e-most/fiskalno-jezgro';
import { CoreModule, type Zamene } from '../app/core.module.js';
import { CLOCK, CONFIG, DB, DISPECER, LOGGER, OUTBOX_SINK, POCETNI_OBILAZAK } from '../app/tokens.js';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import { OutboxDispatcher } from './outbox-dispatcher.js';
import type { OutboxSink } from './outbox-sink.js';
import { FileWebhookTajne, WebhookSink, type WebhookTajne } from './webhook-sink.js';
import { WorkerService } from './worker.service.js';

export interface ZameneWorkera extends Zamene {
  sink?: OutboxSink;
  webhookTajne?: WebhookTajne;
  /** Testovi ga gase: obilazak svih organizacija zovu sami. */
  pocetniObilazak?: boolean;
  /** Stalna isporuka outbox-a (podrazumevano da); bez nje isporučuje obilazak organizacije. */
  dispecer?: boolean;
}

const STALNA_ISPORUKA = Symbol('ESIR_STALNA_ISPORUKA');

@Injectable()
class RadDispecera implements OnModuleInit, BeforeApplicationShutdown {
  constructor(
    @Inject(DISPECER) private readonly dispecer: OutboxDispatcher,
    @Inject(STALNA_ISPORUKA) private readonly stalna: boolean,
  ) {}

  onModuleInit(): void {
    if (this.stalna) this.dispecer.pokreni();
  }

  /** Pre zatvaranja baze: isporuke u toku se dovrše i upišu. */
  async beforeApplicationShutdown(): Promise<void> {
    await this.dispecer.zaustavi();
  }
}

@Module({})
export class WorkerModule {
  static register(z: ZameneWorkera): DynamicModule {
    return {
      module: WorkerModule,
      imports: [CoreModule.register({ proces: 'esir-worker', ...z })],
      providers: [
        {
          provide: OUTBOX_SINK,
          useFactory: (cfg: Config, sat: Clock): OutboxSink =>
            z.sink ??
            new WebhookSink({
              tajne: z.webhookTajne ?? new FileWebhookTajne(cfg.webhookSecretsFile),
              sat,
              timeoutMs: cfg.outbox.rokIsporukeMs,
              dozvoliHttp: cfg.webhookAllowHttp,
            }),
          inject: [CONFIG, CLOCK],
        },
        {
          provide: DISPECER,
          useFactory: (db: Db, sink: OutboxSink, sat: Clock, log: Logger, cfg: Config) => new OutboxDispatcher(db, sink, sat, log, cfg.outbox),
          inject: [DB, OUTBOX_SINK, CLOCK, LOGGER, CONFIG],
        },
        { provide: STALNA_ISPORUKA, useValue: z.dispecer ?? true },
        RadDispecera,
        { provide: POCETNI_OBILAZAK, useValue: z.pocetniObilazak ?? true },
        WorkerService,
      ],
      exports: [WorkerService, DISPECER],
    };
  }
}
