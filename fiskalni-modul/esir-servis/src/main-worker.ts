import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ucitajConfig } from './config.js';
import { zastitiProces } from './ports/redakcija.js';
import { WorkerModule } from './worker/worker.module.js';

zastitiProces();
const config = ucitajConfig();
const app = await NestFactory.createApplicationContext(WorkerModule.register({ config }), { logger: ['error', 'warn'] });
app.enableShutdownHooks();
process.stdout.write(JSON.stringify({ t: new Date().toISOString(), nivo: 'info', poruka: 'worker pokrenut', intervalMs: config.workerIntervalMs }) + '\n');
