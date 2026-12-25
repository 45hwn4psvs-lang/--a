import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { DB, CONFIG } from '../app/tokens.js';
import type { Config } from '../config.js';
import type { Db } from '../db/db.js';
import type { Autentifikacija } from '../tenancy/api-keys.js';
import { Auth, ApiKeyGuard } from './auth.js';
import { ApiProblem } from './errors.js';
import { ApiGreske, jsonSema } from './openapi-schema.js';
import { ReceiptsService } from './receipts.service.js';
import { racunSaKopijomSema, statusSema, zahtevZaRacunSema, zdravljeSema, type ZahtevZaRacunApi } from './schemas.js';
import { StatusService } from './status.service.js';
import { ZodPipe } from './zod-pipe.js';

const IDEM_KLJUC = /^[\x21-\x7E]{1,255}$/;

function zahtevajIdemKljuc(kljuc: string | undefined): asserts kljuc is string {
  if (kljuc === undefined || kljuc === '') {
    throw new ApiProblem(400, 'idempotency_key_required', 'Zaglavlje Idempotency-Key je obavezno na svakom POST zahtevu.');
  }
  if (!IDEM_KLJUC.test(kljuc)) {
    throw new ApiProblem(400, 'idempotency_key_invalid', 'Idempotency-Key mora imati 1–255 vidljivih ASCII znakova.');
  }
}

@ApiTags('receipts')
@ApiBearerAuth('bearer')
@UseGuards(ApiKeyGuard)
@Controller('v1/receipts')
export class ReceiptsController {
  constructor(@Inject(ReceiptsService) private readonly racuni: ReceiptsService) {}

  @Post()
  @ApiOperation({
    summary: 'Izdaje fiskalni dokument',
    description:
      'type: normal, training, proforma, advance (stavke i plaćanja), copy (referenca na original) ili refund (referenca na original, obavezan kupac). ' +
      'Idempotency-Key je obavezan: isti ključ sa istim telom vraća isti račun (200, Idempotent-Replayed: true), isti ključ sa drugim telom 409. ' +
      'Odgovor je 201 za izdat račun, 202 dok je u obradi ili je ishod nepoznat, a 422 kad račun nije izdat (odbijen ili za pregled). ' +
      'test_ ključ vidi samo sandbox prodajna mesta (promet se tamo beleži kao Training), live_ samo produkcijska.',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Jedinstven ključ zahteva (1–255 vidljivih ASCII znakova).', schema: { type: 'string', minLength: 1, maxLength: 255 } })
  @ApiBody({ schema: jsonSema(zahtevZaRacunSema, 'input') })
  @ApiResponse({ status: 201, description: 'Račun je izdat.', schema: jsonSema(racunSaKopijomSema) })
  @ApiResponse({ status: 200, description: 'Ponovljen zahtev: isti račun kao prvi put.', schema: jsonSema(racunSaKopijomSema) })
  @ApiResponse({ status: 202, description: 'Račun je u obradi ili je ishod kod PFR-a nepoznat; pratiti GET /v1/receipts/{id}.', schema: jsonSema(racunSaKopijomSema) })
  @ApiGreske(400, 401, 404, 409, 422, 500)
  @HttpCode(201)
  async kreiraj(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Body(new ZodPipe(zahtevZaRacunSema)) telo: ZahtevZaRacunApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    const { racun, ponovljen } = await this.racuni.kreiraj(auth, kljuc, telo);
    if (ponovljen) res.setHeader('Idempotent-Replayed', 'true');
    switch (racun.status) {
      case 'issued':
        res.status(ponovljen ? 200 : 201);
        return racun;
      case 'processing':
      case 'outcome_unknown':
        res.status(202);
        return racun;
      case 'rejected':
        throw new ApiProblem(422, 'receipt_rejected', 'PFR je odbio račun.', { receipt: racun });
      case 'needs_review':
        throw new ApiProblem(422, 'receipt_needs_review', 'Račun nije poslat PFR-u i čeka pregled.', { receipt: racun });
      case 'otkazan':
        throw new ApiProblem(422, 'receipt_cancelled', 'Račun je otkazan i nije izdat.', { receipt: racun });
    }
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Otkazuje račun koji nije izdat',
    description:
      'Dozvoljeno samo ako račun nikad nije poslat PFR-u ili provera kod PU posle perioda mirovanja kaže da ne postoji. ' +
      'Posle otkazivanja ista prodaja sme pod novim Idempotency-Key. Ponovljen poziv vraća isti otkazan račun.',
  })
  @ApiParam({ name: 'id', description: 'Identifikator računa.' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Jedinstven ključ zahteva (1–255 vidljivih ASCII znakova).', schema: { type: 'string', minLength: 1, maxLength: 255 } })
  @ApiOkResponse({ description: 'Račun je otkazan.', schema: jsonSema(racunSaKopijomSema) })
  @ApiGreske(400, 401, 404, 409, 500)
  @HttpCode(200)
  async otkazi(@Auth() auth: Autentifikacija, @Headers('idempotency-key') kljuc: string | undefined, @Param('id') id: string): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return this.racuni.otkazi(auth, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Vraća račun po identifikatoru' })
  @ApiParam({ name: 'id', description: 'Identifikator računa iz odgovora na POST.' })
  @ApiOkResponse({ schema: jsonSema(racunSaKopijomSema) })
  @ApiGreske(401, 404, 500)
  async jedan(@Auth() auth: Autentifikacija, @Param('id') id: string): Promise<unknown> {
    return this.racuni.procitaj(auth, id);
  }
}

@ApiTags('status')
@ApiBearerAuth('bearer')
@UseGuards(ApiKeyGuard)
@Controller('v1/status')
export class StatusController {
  constructor(@Inject(StatusService) private readonly status: StatusService) {}

  @Get()
  @ApiOperation({ summary: 'Stanje veze sa PFR-om i važeće poreske stope', description: 'Stope dolaze sa PFR-a (GET /api/v3/status) i razlikuju se između sandbox-a i produkcije.' })
  @ApiQuery({ name: 'sales_point_id', required: false, description: 'Samo to prodajno mesto.' })
  @ApiOkResponse({ schema: jsonSema(statusSema) })
  @ApiGreske(401, 404, 500)
  async stanje(@Auth() auth: Autentifikacija, @Query('sales_point_id') mesto?: string): Promise<unknown> {
    if (mesto !== undefined && !z.uuid().safeParse(mesto).success) {
      throw new ApiProblem(422, 'validation_failed', 'sales_point_id mora biti uuid.');
    }
    return this.status.status(auth, mesto);
  }
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Zdravlje servisa (bez autentifikacije)' })
  @ApiOkResponse({ schema: jsonSema(zdravljeSema) })
  @ApiResponse({ status: 503, description: 'Baza nije dostupna.', schema: jsonSema(zdravljeSema) })
  async zdravlje(@Res({ passthrough: true }) res: Response): Promise<unknown> {
    let db: 'up' | 'down' = 'up';
    try {
      await this.db.bezOrganizacije('SELECT 1');
    } catch {
      db = 'down';
    }
    if (db === 'down') res.status(503);
    return { status: db === 'up' ? 'ok' : 'degraded', version: this.cfg.serviceVersion, db, time: new Date().toISOString() };
  }
}
