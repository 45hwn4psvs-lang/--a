import { Module, type DynamicModule } from '@nestjs/common';
import { CoreModule, type Zamene } from '../app/core.module.js';
import { ApiKeyGuard } from './auth.js';
import { HealthController, ReceiptsController, StatusController } from './controllers.js';
import { ReceiptsService } from './receipts.service.js';
import { StatusService } from './status.service.js';

@Module({})
export class ApiModule {
  static register(zamene: Zamene): DynamicModule {
    return {
      module: ApiModule,
      imports: [CoreModule.register({ proces: 'esir-api', ...zamene })],
      controllers: [ReceiptsController, StatusController, HealthController],
      providers: [ReceiptsService, StatusService, ApiKeyGuard],
    };
  }
}
