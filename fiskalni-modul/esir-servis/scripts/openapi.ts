// Generiše OpenAPI 3.1 dokument iz koda (bez baze i bez mreže): `npm run openapi [putanja]`, podrazumevano ./openapi.json.
import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { ApiModule } from '../src/api/api.module.js';
import { napraviOpenApi } from '../src/api/bootstrap.js';
import { ucitajConfig } from '../src/config.js';
import { MemorijskeTajne } from '@e-most/fiskalno-jezgro/testing';

const izlaz = process.argv[2] ?? 'openapi.json';
// Pool ka bazi se ne otvara dok se ne pošalje upit, pa lažni URL ne smeta.
const config = ucitajConfig({ DATABASE_URL: 'postgres://nema-baze.invalid/esir' });
const app = await NestFactory.create(
  ApiModule.register({
    config,
    tajne: new MemorijskeTajne(),
    http: { posalji: () => Promise.reject(new Error('mreža nije dostupna pri generisanju dokumenta')) },
  }),
  { logger: false },
);
await app.init();
const dokument = napraviOpenApi(app, config.serviceVersion);
writeFileSync(izlaz, JSON.stringify(dokument, null, 2) + '\n');
await app.close();
console.log(`OpenAPI ${dokument.openapi}: ${Object.keys(dokument.paths).length} putanja, upisano u ${izlaz}`);
