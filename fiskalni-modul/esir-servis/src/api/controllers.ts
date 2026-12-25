import { applyDecorators, Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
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
import { AdvancesService } from './advances.service.js';
import type { Ishod } from './idempotency.service.js';
import { ReceiptsService } from './receipts.service.js';
import {
  avansSema,
  kopijaPoIdSema,
  odbaciSema,
  otvaranjeAvansaSema,
  povracajAvansaSema,
  racunSaKopijomSema,
  statusSema,
  stornoSema,
  uplataAvansaSema,
  zahtevZaRacunSema,
  zatvaranjeAvansaSema,
  zatvaranjeSema,
  zdravljeSema,
  type OtvaranjeAvansaApi,
  type PovracajAvansaApi,
  type RacunApi,
  type StornoApi,
  type UplataAvansaApi,
  type ZahtevZaRacunApi,
  type ZatvaranjeAvansaApi,
} from './schemas.js';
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

/** Uklonjeni oblici zahteva (accept i potvrda „ne postoji kod PU“): stabilan kod umesto 404 ili validation_failed. */
const bezRucnogRazresavanja = (): ApiProblem =>
  new ApiProblem(
    422,
    'manual_resolution_not_supported',
    'Ručno razrešavanje nepoznatog ishoda nije podržano: račun razrešava samo provera kod PFR-a po RequestId-u. ' +
      'Ako provera trajno ne radi (alarm potrebna_rucna_intervencija), postupite po runbook-u.',
  );

const IdemZaglavlje = (): MethodDecorator =>
  ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Jedinstven ključ zahteva (1–255 vidljivih ASCII znakova).', schema: { type: 'string', minLength: 1, maxLength: 255 } });

/** Odgovori POST radnje koja izdaje dokument. */
const Izdavanje = (sema: z.ZodType): MethodDecorator =>
  applyDecorators(
    IdemZaglavlje(),
    ApiResponse({ status: 201, description: 'Izdato.', schema: jsonSema(sema) }),
    ApiResponse({ status: 200, description: 'Ponovljen zahtev: isti ishod kao prvi put.', schema: jsonSema(sema) }),
    ApiResponse({ status: 202, description: 'U obradi ili je ishod kod PFR-a nepoznat; pratiti GET /v1/receipts/{id}.', schema: jsonSema(sema) }),
    ApiGreske(400, 401, 404, 409, 422, 500),
  );

/** HTTP status i greška prema statusu računa. */
function zakljuci(res: Response, status: RacunApi['status'], ponovljen: boolean, detalji: unknown): void {
  if (ponovljen) res.setHeader('Idempotent-Replayed', 'true');
  switch (status) {
    case 'issued':
      res.status(ponovljen ? 200 : 201);
      return;
    case 'processing':
    case 'outcome_unknown':
      res.status(202);
      return;
    case 'rejected':
      throw new ApiProblem(422, 'receipt_rejected', 'PFR je odbio račun.', detalji);
    case 'needs_review':
      throw new ApiProblem(422, 'receipt_needs_review', 'Račun nije poslat PFR-u i čeka pregled.', detalji);
    case 'otkazan':
      throw new ApiProblem(422, 'receipt_cancelled', 'Račun je otkazan i nije izdat.', detalji);
  }
}

function racunIli<T extends RacunApi>(res: Response, { odgovor, ponovljen }: Ishod<T>): T {
  zakljuci(res, odgovor.status, ponovljen, { receipt: odgovor });
  return odgovor;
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
      'type: normal, training, proforma (stavke i plaćanja), copy (referenca na original), refund ili training_refund (referenca, obavezan kupac), ' +
      'proforma_refund (cela refundacija predračuna). Avansi idu preko /v1/advances. ' +
      'Idempotency-Key je obavezan: isti ključ sa istim telom vraća isti račun (200, Idempotent-Replayed: true), isti ključ sa drugim telom 409. ' +
      'Odgovor je 201 za izdat račun, 202 dok je u obradi ili je ishod nepoznat, a 422 kad račun nije izdat (odbijen ili za pregled). ' +
      'test_ ključ vidi samo sandbox prodajna mesta (sve vrste dokumenata, bez poreskog dejstva), live_ samo produkcijska. ' +
      'live_ ključ ne izdaje dok ESIR broj nije podešen.',
  })
  @ApiBody({ schema: jsonSema(zahtevZaRacunSema, 'input') })
  @Izdavanje(racunSaKopijomSema)
  @HttpCode(201)
  async kreiraj(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Body(new ZodPipe(zahtevZaRacunSema)) telo: ZahtevZaRacunApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return racunIli(res, await this.racuni.kreiraj(auth, kljuc, telo));
  }

  @Post(':id/copy')
  @ApiOperation({ summary: 'Kopija izdatog računa ili refundacije', description: 'Kopija refundacije upućuje na refundaciju. Kopija se ne kopira.' })
  @ApiParam({ name: 'id', description: 'Identifikator računa ili refundacije.' })
  @Izdavanje(racunSaKopijomSema)
  @HttpCode(201)
  async kopija(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Param('id') id: string,
    @Body(new ZodPipe(kopijaPoIdSema)) _telo: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return racunIli(res, await this.racuni.kopija(auth, kljuc, id));
  }

  @Post(':id/storno')
  @ApiOperation({ summary: 'Storno greškom izdatog računa', description: 'Puna refundacija sa PIB-om prodavca kao kupcem i obaveznim razlogom.' })
  @ApiParam({ name: 'id', description: 'Identifikator računa.' })
  @ApiBody({ schema: jsonSema(stornoSema, 'input') })
  @Izdavanje(racunSaKopijomSema)
  @HttpCode(201)
  async storno(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Param('id') id: string,
    @Body(new ZodPipe(stornoSema)) telo: StornoApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return racunIli(res, await this.racuni.storno(auth, kljuc, id, telo));
  }

  @Post(':id/accept')
  @ApiOperation({
    summary: 'Nije podržano: ručno prihvatanje računa (uvek 422 manual_resolution_not_supported)',
    description:
      'Nepoznat ishod razrešava samo provera kod PFR-a po RequestId-u (automatski, uključujući naknadnu proveru). ' +
      'Broj računa sa portala PU se ne unosi. Ako provera trajno ne radi (alarm potrebna_rucna_intervencija), postupa se po runbook-u.',
    deprecated: true,
  })
  @ApiParam({ name: 'id', description: 'Identifikator računa.' })
  @ApiGreske(401, 422, 500)
  prihvati(): never {
    throw bezRucnogRazresavanja();
  }

  @Post(':id/reject')
  @ApiOperation({
    summary: 'Operater zatvara zapis koji sigurno nema račun kod PU (live_: operatorski ključ)',
    description:
      'Samo za zapis u proveri čiji nijedan pokušaj nije mogao da bude potpisan (nije poslat ili ga je PFR odbio), ili posle ' +
      'dva odgovora „ne postoji“ razmaknuta za period mirovanja. Inače 409 action_not_allowed: nepoznat ishod razrešava samo ' +
      'provera kod PFR-a, a ako ona trajno ne radi, postupa se po runbook-u. Potvrda „ne postoji kod PU“ se ne prima ' +
      '(422 manual_resolution_not_supported). Ako provera nađe naš račun, on se upisuje i odgovor je 409. Ako se račun nađe ' +
      'posle odluke, upisuje se uz alarm (potreban_storno samo kad prodaja ima i drugi račun, inače odluka_opovrgnuta_proveriti). ' +
      'Operater, razlog i API ključ ostaju u dnevniku računa.',
  })
  @ApiParam({ name: 'id', description: 'Identifikator računa.' })
  @ApiBody({ schema: jsonSema(odbaciSema, 'input') })
  @IdemZaglavlje()
  @ApiOkResponse({ schema: jsonSema(racunSaKopijomSema) })
  @ApiGreske(400, 401, 403, 404, 409, 422, 500)
  @HttpCode(200)
  async odbaci(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Param('id') id: string,
    @Body() telo: unknown,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    if (typeof telo === 'object' && telo !== null && 'not_at_tax_authority' in telo) throw bezRucnogRazresavanja();
    const b = odbaciSema.parse(telo);
    zahtevajIdemKljuc(kljuc);
    return this.odluka(res, await this.racuni.odbaci(auth, kljuc, id, b));
  }

  private odluka(res: Response, { odgovor, ponovljen }: Ishod<unknown>): unknown {
    if (ponovljen) res.setHeader('Idempotent-Replayed', 'true');
    return odgovor;
  }

  @Post(':id/cancel')
  @ApiOperation({
    summary: 'Otkazuje račun koji nije izdat',
    description:
      'Dozvoljeno samo ako račun nikad nije poslat PFR-u ili provera kod PU posle perioda mirovanja kaže da ne postoji. ' +
      'Posle otkazivanja ista prodaja sme pod novim Idempotency-Key. Ponovljen poziv vraća isti otkazan račun.',
  })
  @ApiParam({ name: 'id', description: 'Identifikator računa.' })
  @IdemZaglavlje()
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

@ApiTags('advances')
@ApiBearerAuth('bearer')
@UseGuards(ApiKeyGuard)
@Controller('v1/advances')
export class AdvancesController {
  constructor(@Inject(AdvancesService) private readonly avansi: AdvancesService) {}

  @Post()
  @ApiOperation({ summary: 'Otvara avansni lanac porudžbine (prvi Avans Prodaja)' })
  @ApiBody({ schema: jsonSema(otvaranjeAvansaSema, 'input') })
  @Izdavanje(avansSema)
  @HttpCode(201)
  async otvori(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Body(new ZodPipe(otvaranjeAvansaSema)) telo: OtvaranjeAvansaApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return racunIli(res, await this.avansi.otvori(auth, kljuc, telo));
  }

  @Post(':chainId/payments')
  @ApiOperation({ summary: 'Dodatna uplata avansa (Avans Prodaja) na isto prodajno mesto' })
  @ApiParam({ name: 'chainId', description: 'chain.id iz odgovora.' })
  @ApiBody({ schema: jsonSema(uplataAvansaSema, 'input') })
  @Izdavanje(avansSema)
  @HttpCode(201)
  async uplati(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Param('chainId') chainId: string,
    @Body(new ZodPipe(uplataAvansaSema)) telo: UplataAvansaApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return racunIli(res, await this.avansi.uplati(auth, kljuc, chainId, telo));
  }

  @Post(':chainId/close')
  @ApiOperation({
    summary: 'Zatvara lanac konačnim računom',
    description:
      'Izdaje Avans Refundaciju pa Promet Prodaju koja upućuje na nju. Ako je refundacija izdata a konačni nije (chain.final_sale_pending), ' +
      'ponovite zahtev sa istim Idempotency-Key: šalje se samo konačni.',
  })
  @ApiParam({ name: 'chainId', description: 'chain.id iz odgovora.' })
  @ApiBody({ schema: jsonSema(zatvaranjeAvansaSema, 'input') })
  @Izdavanje(zatvaranjeSema)
  @HttpCode(201)
  async zatvori(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Param('chainId') chainId: string,
    @Body(new ZodPipe(zatvaranjeAvansaSema)) telo: ZatvaranjeAvansaApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    const { odgovor, ponovljen } = await this.avansi.zatvori(auth, kljuc, chainId, telo);
    // Presudan je konačni; bez njega refundacija avansa (koja ga je zaustavila).
    const racun = odgovor.final_receipt ?? odgovor.advance_refund;
    if (racun) zakljuci(res, racun.status, ponovljen, { advance_close: odgovor });
    return odgovor;
  }

  @Post(':chainId/refund')
  @ApiOperation({ summary: 'Povraćaj avansa kupcu (Avans Refundacija), ceo ili delimičan' })
  @ApiParam({ name: 'chainId', description: 'chain.id iz odgovora.' })
  @ApiBody({ schema: jsonSema(povracajAvansaSema, 'input') })
  @Izdavanje(avansSema)
  @HttpCode(201)
  async vrati(
    @Auth() auth: Autentifikacija,
    @Headers('idempotency-key') kljuc: string | undefined,
    @Param('chainId') chainId: string,
    @Body(new ZodPipe(povracajAvansaSema)) telo: PovracajAvansaApi,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    zahtevajIdemKljuc(kljuc);
    return racunIli(res, await this.avansi.vrati(auth, kljuc, chainId, telo));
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
