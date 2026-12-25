import { readFile } from 'node:fs/promises';
import type { SecretStore, TajneMesta } from '@e-most/fiskalno-jezgro';

/** Greška tajni: poruka sme da nosi samo NAZIVE ključeva, nikad vrednosti ni putanje do sertifikata. */
export class GreskaTajne extends Error {
  constructor(poruka: string) {
    super(poruka);
    this.name = 'GreskaTajne';
  }
}

const REF = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function parsirajEnvFajl(tekst: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const sirov of tekst.split(/\r?\n/)) {
    const red = sirov.trim();
    if (!red || red.startsWith('#')) continue;
    const i = red.indexOf('=');
    if (i <= 0) continue;
    const kljuc = red.slice(0, i).replace(/^export\s+/, '').trim();
    let vrednost = red.slice(i + 1).trim();
    if (vrednost.length >= 2 && (vrednost[0] === '"' || vrednost[0] === "'") && vrednost.endsWith(vrednost[0] as string)) {
      vrednost = vrednost.slice(1, -1);
    }
    m.set(kljuc, vrednost);
  }
  return m;
}

/**
 * Tajne iz fajla (putanja iz env, npr. ESIR_SANDBOX_ENV=/root/.esir-sandbox/sandbox.env). Fajl se NE učitava u
 * process.env, a vrednosti se čitaju tek kad zatrebaju i ne zadržavaju. Za referencu `sandbox` traže se:
 *   ESIR_SANDBOX_PFX         putanja do .pfx fajla (ili sam sadržaj u base64)
 *   ESIR_SANDBOX_PFX_LOZINKA lozinka .pfx fajla
 *   ESIR_SANDBOX_PAK         PAK koji ide u zaglavlje PAC
 * TODO(g): produkcijske tajne obveznika idu u šifrovani sef po tenant-u (envelope, KMS), ne u fajl (ADR (g), PU-09).
 */
export class FileSecretStore implements SecretStore {
  constructor(private readonly envFajl: string) {}

  async procitaj(ref: string): Promise<TajneMesta> {
    if (!REF.test(ref)) throw new GreskaTajne('Neispravna referenca tajne.');
    let env: Map<string, string>;
    try {
      env = parsirajEnvFajl(await readFile(this.envFajl, 'utf8'));
    } catch {
      throw new GreskaTajne('Fajl sa tajnama nije moguće pročitati (ESIR_SANDBOX_ENV).');
    }
    const prefiks = `ESIR_${ref.toUpperCase().replace(/-/g, '_')}_`;
    const uzmi = (ime: string): string => {
      const v = env.get(prefiks + ime);
      if (!v) throw new GreskaTajne(`Tajna "${ref}" nije potpuna: nedostaje ${prefiks}${ime}.`);
      return v;
    };
    const pfxIzvor = uzmi('PFX');
    const lozinka = uzmi('PFX_LOZINKA');
    const pak = uzmi('PAK');
    let pfx: Uint8Array;
    try {
      pfx = pfxIzvor.startsWith('/') ? await readFile(pfxIzvor) : Buffer.from(pfxIzvor, 'base64');
    } catch {
      throw new GreskaTajne(`Sertifikat za "${ref}" (${prefiks}PFX) nije moguće pročitati.`);
    }
    if (pfx.length === 0) throw new GreskaTajne(`Sertifikat za "${ref}" (${prefiks}PFX) je prazan.`);
    return { pfx, lozinka, pak };
  }
}
