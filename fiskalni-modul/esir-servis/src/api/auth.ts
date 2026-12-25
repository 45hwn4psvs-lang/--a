import { createParamDecorator, Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ApiKeyService, type Autentifikacija } from '../tenancy/api-keys.js';
import { ApiProblem } from './errors.js';

export type ZahtevSaAuth = Request & { auth?: Autentifikacija; id?: string };

/** Bearer API ključ (test_… ili live_…). Ključ se nikad ne loguje; u bazi je samo njegov SHA-256. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(@Inject(ApiKeyService) private readonly kljucevi: ApiKeyService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ZahtevSaAuth>();
    const zaglavlje = req.headers.authorization;
    const m = typeof zaglavlje === 'string' ? /^Bearer\s+(\S+)$/i.exec(zaglavlje) : null;
    const token = m?.[1];
    const nepotpun = (poruka: string): never => {
      throw new ApiProblem(401, 'unauthorized', poruka, undefined, { 'WWW-Authenticate': 'Bearer' });
    };
    if (!token) return nepotpun('Potreban je API ključ: Authorization: Bearer <ključ>.');
    const auth = await this.kljucevi.proveri(token);
    if (!auth) return nepotpun('API ključ nije ispravan ili je opozvan.');
    req.auth = auth;
    return true;
  }
}

/** Parametar kontrolera: autentifikovani tenant i okruženje ključa. */
export const Auth = createParamDecorator((_podatak: unknown, ctx: ExecutionContext): Autentifikacija => {
  const auth = ctx.switchToHttp().getRequest<ZahtevSaAuth>().auth;
  if (!auth) throw new ApiProblem(401, 'unauthorized', 'Nema autentifikacije.');
  return auth;
});
