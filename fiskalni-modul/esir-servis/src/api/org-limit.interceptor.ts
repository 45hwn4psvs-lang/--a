import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { finalize, type Observable } from 'rxjs';
import { CONFIG } from '../app/tokens.js';
import type { Config } from '../config.js';
import type { ZahtevSaAuth } from './auth.js';
import { ApiProblem } from './errors.js';

/**
 * Najviše zahteva jedne organizacije istovremeno u ovom procesu. Preko toga odmah `429` sa `Retry-After`: talas jedne
 * organizacije ne pravi red (procesor, konekcije baze, pozivi PFR-a) ispred ostalih. Odbijen zahtev nije ništa
 * upisao, pa klijent ponavlja sa istim `Idempotency-Key`.
 */
@Injectable()
export class OrgLimitInterceptor implements NestInterceptor {
  private readonly uToku = new Map<string, number>();

  constructor(@Inject(CONFIG) private readonly cfg: Config) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    // Guard je već postavio `auth`; javne putanje (zdravlje, opis API-ja) ga nemaju i ne broje se.
    const org = ctx.switchToHttp().getRequest<ZahtevSaAuth>().auth?.organizationId;
    if (org === undefined) return next.handle();
    const trenutno = this.uToku.get(org) ?? 0;
    if (trenutno >= this.cfg.orgMaxInFlight) {
      throw new ApiProblem(429, 'too_many_requests', 'Previše istovremenih zahteva ove organizacije; ponovite uskoro.', undefined, { 'Retry-After': '1' });
    }
    this.uToku.set(org, trenutno + 1);
    return next.handle().pipe(
      finalize(() => {
        const n = (this.uToku.get(org) ?? 1) - 1;
        if (n <= 0) this.uToku.delete(org);
        else this.uToku.set(org, n);
      }),
    );
  }
}
