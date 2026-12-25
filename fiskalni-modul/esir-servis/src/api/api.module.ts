import { APP_INTERCEPTOR } from '@nestjs/core';
import { Module, type DynamicModule } from '@nestjs/common';
import { CoreModule, type Zamene } from '../app/core.module.js';
import { ApiKeyGuard } from './auth.js';
import { OrgLimitInterceptor } from './org-limit.interceptor.js';
import { AdvancesController, HealthController, ReceiptsController, StatusController } from './controllers.js';
import { AdvancesService } from './advances.service.js';
import { IdempotencyService } from './idempotency.service.js';
import { ReceiptsService } from './receipts.service.js';
import { StatusService } from './status.service.js';

@Module({})
export class ApiModule {
  static register(zamene: Zamene): DynamicModule {
    return {
      module: ApiModule,
      imports: [CoreModule.register({ proces: 'esir-api', ...zamene })],
      controllers: [ReceiptsController, AdvancesController, StatusController, HealthController],
      providers: [IdempotencyService, ReceiptsService, AdvancesService, StatusService, ApiKeyGuard, { provide: APP_INTERCEPTOR, useClass: OrgLimitInterceptor }],
    };
  }
}
