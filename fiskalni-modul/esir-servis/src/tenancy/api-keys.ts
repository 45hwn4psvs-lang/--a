import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DB } from '../app/tokens.js';
import type { Db } from '../db/db.js';

export type OkruzenjeKljuca = 'test' | 'live';

/** Okruženje prodajnog mesta prema vrsti ključa: test_ samo sandbox, live_ samo produkcija (ADR (f)). */
export type OkruzenjeMesta = 'sandbox' | 'production';
export const MESTA_ZA_KLJUC: Record<OkruzenjeKljuca, OkruzenjeMesta> = { test: 'sandbox', live: 'production' };

export interface Autentifikacija {
  organizationId: string;
  apiKeyId: string;
  okruzenje: OkruzenjeKljuca;
}

export interface NoviKljuc {
  /** Pun ključ: prikazuje se samo jednom, u bazi ostaje samo SHA-256. */
  kljuc: string;
  hash: string;
  prefiks: string;
}

const OBLIK = /^(test|live)_[A-Za-z0-9_-]{32,128}$/;

export function hesKljuca(kljuc: string): string {
  return createHash('sha256').update(kljuc, 'utf8').digest('hex');
}

export function napraviKljuc(okruzenje: OkruzenjeKljuca): NoviKljuc {
  const kljuc = `${okruzenje}_${randomBytes(24).toString('base64url')}`;
  return { kljuc, hash: hesKljuca(kljuc), prefiks: kljuc.slice(0, okruzenje.length + 1 + 6) };
}

@Injectable()
export class ApiKeyService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Proverava ključ preko SECURITY DEFINER funkcije (pre nego što se zna tenant, RLS bi sakrio sve redove).
   * Ključ koji ne liči na naš ne ide u bazu.
   */
  async proveri(kljuc: string): Promise<Autentifikacija | undefined> {
    if (!OBLIK.test(kljuc)) return undefined;
    const redovi = await this.db.bezOrganizacije<{ organization_id: string; api_key_id: string; environment: OkruzenjeKljuca }>(
      'SELECT organization_id, api_key_id, environment FROM esir_auth_api_key($1)',
      [hesKljuca(kljuc)],
    );
    const r = redovi[0];
    if (!r) return undefined;
    return { organizationId: r.organization_id, apiKeyId: r.api_key_id, okruzenje: r.environment };
  }
}
