import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileSecretStore, GreskaTajne, parsirajEnvFajl } from '../src/ports/file-secret-store.js';
import { TajneZaPfr } from '../src/ports/tajne-za-pfr.js';
import { JsonLogger, ocisti } from '../src/ports/json-logger.js';
import { HttpGreska } from '@e-most/fiskalno-jezgro';

const LOZINKA = 'tajna-lozinka-7731';
const PAK = 'tajni-pak-5521';
let dir: string;
let envFajl: string;
let pfxFajl: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'esir-tajne-'));
  pfxFajl = join(dir, 'ima-razmaka u imenu', 'x.pfx').replace(' u imenu', '_u_imenu');
  envFajl = join(dir, 'sandbox.env');
  writeFileSync(join(dir, 'x.pfx'), Buffer.from([1, 2, 3, 4]));
  writeFileSync(
    envFajl,
    [`# komentar`, `ESIR_SANDBOX_PFX=${join(dir, 'x.pfx')}`, `export ESIR_SANDBOX_PFX_LOZINKA="${LOZINKA}"`, `ESIR_SANDBOX_PAK='${PAK}'`, 'ESIR_SANDBOX_JID=AB12', ''].join('\n'),
  );
  writeFileSync(join(dir, 'nepotpun.env'), `ESIR_SANDBOX_PFX=${join(dir, 'x.pfx')}\nESIR_SANDBOX_PAK=${PAK}\n`);
  writeFileSync(join(dir, 'base64.env'), `ESIR_SANDBOX_PFX=${Buffer.from([9, 8, 7]).toString('base64')}\nESIR_SANDBOX_PFX_LOZINKA=${LOZINKA}\nESIR_SANDBOX_PAK=${PAK}\n`);
  writeFileSync(join(dir, 'bez-pfx.env'), `ESIR_SANDBOX_PFX=${join(dir, 'nema.pfx')}\nESIR_SANDBOX_PFX_LOZINKA=${LOZINKA}\nESIR_SANDBOX_PAK=${PAK}\n`);
  void pfxFajl;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('FileSecretStore', () => {
  it('čita pfx, lozinku i PAK iz env fajla (navodnici, export, komentari)', async () => {
    const t = await new FileSecretStore(envFajl).procitaj('sandbox');
    expect([...t.pfx]).toEqual([1, 2, 3, 4]);
    expect(t.lozinka).toBe(LOZINKA);
    expect(t.pak).toBe(PAK);
  });

  it('pfx može biti i base64 sadržaj', async () => {
    const t = await new FileSecretStore(join(dir, 'base64.env')).procitaj('sandbox');
    expect([...t.pfx]).toEqual([9, 8, 7]);
  });

  it('greške navode samo NAZIV ključa, nikad vrednosti ni putanje', async () => {
    const proveri = async (fajl: string, ref = 'sandbox'): Promise<string> => {
      try {
        await new FileSecretStore(fajl).procitaj(ref);
      } catch (e) {
        expect(e).toBeInstanceOf(GreskaTajne);
        return `${(e as Error).message} ${(e as Error).stack ?? ''}`;
      }
      throw new Error('očekivana je greška');
    };
    const nepotpun = await proveri(join(dir, 'nepotpun.env'));
    expect(nepotpun).toContain('ESIR_SANDBOX_PFX_LOZINKA');
    const bezFajla = await proveri(join(dir, 'nema-fajla.env'));
    const bezPfx = await proveri(join(dir, 'bez-pfx.env'));
    const nepoznata = await proveri(envFajl, 'nema-takve');
    for (const poruka of [nepotpun, bezFajla, bezPfx, nepoznata]) {
      expect(poruka).not.toContain(LOZINKA);
      expect(poruka).not.toContain(PAK);
      expect(poruka).not.toContain(dir);
    }
    expect(nepoznata).toContain('ESIR_NEMA_TAKVE_PFX');
    expect(await proveri(envFajl, '../../etc/passwd')).toContain('Neispravna referenca');
  });

  it('parsirajEnvFajl ne pada na čudnim redovima', () => {
    const m = parsirajEnvFajl('A=1\r\n=x\nbez znaka jednako\n  B = "dva"  \n#C=3\n');
    expect([...m.entries()]).toEqual([['A', '1'], ['B', '"dva"'.slice(1, -1)]]);
  });
});

describe('TajneZaPfr', () => {
  it('kvar sefa postaje HttpGreska pre slanja (jezgro ne računa to kao nepoznat ishod), poruka bez tajni', async () => {
    const tajne = new TajneZaPfr(new FileSecretStore(join(dir, 'nepotpun.env')));
    const e = await tajne.procitaj('sandbox').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HttpGreska);
    expect(e).toMatchObject({ faza: 'pre_slanja' });
    expect(`${(e as Error).message}`).not.toContain(PAK);
  });

  it('ispravne tajne prolaze netaknute', async () => {
    const t = await new TajneZaPfr(new FileSecretStore(envFajl)).procitaj('sandbox');
    expect(t.pak).toBe(PAK);
  });
});

describe('JsonLogger', () => {
  it('uklanja osetljiva polja po imenu i piše jedan JSON po redu', () => {
    const redovi: string[] = [];
    const log = new JsonLogger((r) => redovi.push(r));
    log.info('pfr.zahtev', { mesto: 'm1', pak: PAK, PAC: PAK, lozinka: LOZINKA, pfxLozinka: LOZINKA, Authorization: 'Bearer x', apiKey: 'test_abc', status: 200 });
    log.error('greška', { tajna: PAK, razlog: 'x' });
    expect(redovi).toHaveLength(2);
    const prvi = JSON.parse(redovi[0] as string) as Record<string, unknown>;
    expect(prvi).toMatchObject({ nivo: 'info', poruka: 'pfr.zahtev', mesto: 'm1', status: 200, pak: '[uklonjeno]', PAC: '[uklonjeno]', lozinka: '[uklonjeno]', pfxLozinka: '[uklonjeno]', Authorization: '[uklonjeno]', apiKey: '[uklonjeno]' });
    expect(redovi.join('\n')).not.toContain(PAK);
    expect(redovi.join('\n')).not.toContain(LOZINKA);
    expect(ocisti(undefined)).toEqual({});
  });
});
