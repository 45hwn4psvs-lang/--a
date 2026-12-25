import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import { SveGreskeFilter } from './errors.js';

/** Zajedničko podešavanje aplikacije za pravi proces i za testove. */
export function podesiAplikaciju(app: INestApplication, verzija: string): OpenAPIObject {
  app.use((req: Request & { id?: string }, res: Response, next: NextFunction) => {
    // Identifikator zahteva: klijentov ako liči na bezbedan, inače naš.
    const dolazni = req.headers['x-request-id'];
    req.id = typeof dolazni === 'string' && /^[\w.-]{8,64}$/.test(dolazni) ? dolazni : randomUUID();
    res.setHeader('X-Request-Id', req.id);
    next();
  });
  app.useGlobalFilters(new SveGreskeFilter());
  (app.getHttpAdapter().getInstance() as { disable(n: string): void }).disable('x-powered-by');

  const dokument = napraviOpenApi(app, verzija);
  SwaggerModule.setup('docs', app, dokument, { jsonDocumentUrl: 'v1/openapi.json' });
  return dokument;
}

export function napraviOpenApi(app: INestApplication, verzija: string): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('ESIR servis')
    .setDescription(
      'Fiskalizacija računa preko V-PFR-a. Autentifikacija: `Authorization: Bearer <API ključ>`; ključ `test_…` radi samo prema sandbox-u (sve vrste, uključujući obuku), ' +
        '`live_…` samo prema produkciji. Svaki POST traži `Idempotency-Key`.',
    )
    .setVersion(verzija)
    .setOpenAPIVersion('3.1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', description: 'API ključ sa prefiksom test_ ili live_' }, 'bearer')
    .build();
  return SwaggerModule.createDocument(app, config);
}
