import { Inject, Injectable, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import type { Clock, HttpPort, Logger, SecretStore } from '@e-most/fiskalno-jezgro';
import type { Config } from '../config.js';
import { Db } from '../db/db.js';
import { FiscalFactory } from '../fiskal/fiscal-factory.js';
import { FileSecretStore, GreskaTajne } from '../ports/file-secret-store.js';
import { JsonLogger } from '../ports/json-logger.js';
import { NodeHttpsPort, ucitajCa } from '../ports/node-https-port.js';
import { vpfrUrlIzSertifikata, type UrlIzSertifikata } from '../ports/pfx-sertifikat.js';
import { SystemClock } from '../ports/system-clock.js';
import { TajneZaPfr } from '../ports/tajne-za-pfr.js';
import { ApiKeyService } from '../tenancy/api-keys.js';
import { CLOCK, CONFIG, DB, HTTP_PORT, LOGGER, SECRET_STORE, URL_IZ_SERTIFIKATA } from './tokens.js';

/** Zamene za testove i alate; bez njih se sve gradi iz `config`. */
export interface Zamene {
  config: Config;
  db?: Db;
  http?: HttpPort;
  tajne?: SecretStore;
  sat?: Clock;
  log?: Logger;
  urlIzSertifikata?: UrlIzSertifikata;
  /** Ime procesa u pg_stat_activity (api / worker). */
  proces?: string;
}

const DB_VLASNISTVO = Symbol('ESIR_DB_OWNED');

/** Zatvara pool samo ako ga je napravio ovaj modul (test koji prosledi svoj `Db` njime i upravlja). */
@Injectable()
class ZatvaranjeBaze implements OnApplicationShutdown {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(DB_VLASNISTVO) private readonly moje: boolean,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.moje) await this.db.zatvori();
  }
}

class TajneNisuPodesene implements SecretStore {
  procitaj(): never {
    throw new GreskaTajne('Tajne nisu podešene (ESIR_SANDBOX_ENV).');
  }
}

@Module({})
export class CoreModule {
  static register(z: Zamene): DynamicModule {
    return {
      module: CoreModule,
      providers: [
        { provide: CONFIG, useValue: z.config },
        {
          provide: DB,
          useValue: z.db ?? new Db({ connectionString: z.config.databaseUrl, max: z.config.poolMax, applicationName: z.proces ?? 'esir', ...(z.log ? { log: z.log } : {}) }),
        },
        { provide: DB_VLASNISTVO, useValue: z.db === undefined },
        ZatvaranjeBaze,
        {
          provide: HTTP_PORT,
          useFactory: async (): Promise<HttpPort> => {
            if (z.http) return z.http;
            const ca = await Promise.all(z.config.extraCaFiles.map((f) => ucitajCa(f)));
            return new NodeHttpsPort({ dodatniCa: ca });
          },
        },
        {
          provide: SECRET_STORE,
          useValue: new TajneZaPfr(z.tajne ?? (z.config.secretsFile ? new FileSecretStore(z.config.secretsFile) : new TajneNisuPodesene())),
        },
        { provide: CLOCK, useValue: z.sat ?? new SystemClock() },
        { provide: LOGGER, useValue: z.log ?? new JsonLogger() },
        { provide: URL_IZ_SERTIFIKATA, useValue: z.urlIzSertifikata ?? vpfrUrlIzSertifikata },
        FiscalFactory,
        ApiKeyService,
      ],
      exports: [CONFIG, DB, HTTP_PORT, SECRET_STORE, CLOCK, LOGGER, FiscalFactory, ApiKeyService],
    };
  }
}
