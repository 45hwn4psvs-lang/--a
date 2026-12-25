import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ApiModule } from './api/api.module.js';
import { podesiAplikaciju } from './api/bootstrap.js';
import { ucitajConfig } from './config.js';
import { zastitiProces } from './ports/redakcija.js';

zastitiProces();
const config = ucitajConfig();
const app = await NestFactory.create(ApiModule.register({ config }), { logger: ['error', 'warn'] });
podesiAplikaciju(app, config.serviceVersion);
app.enableShutdownHooks();
await app.listen(config.port, config.host);
process.stdout.write(JSON.stringify({ t: new Date().toISOString(), nivo: 'info', poruka: 'api pokrenut', port: config.port }) + '\n');
