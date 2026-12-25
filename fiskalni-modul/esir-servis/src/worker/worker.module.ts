import { Module, type DynamicModule } from '@nestjs/common';
import type { Logger } from '@e-most/fiskalno-jezgro';
import { CoreModule, type Zamene } from '../app/core.module.js';
import { LOGGER, OUTBOX_SINK } from '../app/tokens.js';
import { LogOutboxSink, type OutboxSink } from './outbox-sink.js';
import { WorkerService } from './worker.service.js';

export interface ZameneWorkera extends Zamene {
  sink?: OutboxSink;
}

@Module({})
export class WorkerModule {
  static register(z: ZameneWorkera): DynamicModule {
    return {
      module: WorkerModule,
      imports: [CoreModule.register({ proces: 'esir-worker', ...z })],
      providers: [
        { provide: OUTBOX_SINK, useFactory: (log: Logger): OutboxSink => z.sink ?? new LogOutboxSink(log), inject: [LOGGER] },
        WorkerService,
      ],
      exports: [WorkerService],
    };
  }
}
