/** Cena po jednom PFR pozivu na niti događaja: TLS kontekst (kao NodeHttpsPort) i čitanje tajne (kao identitet()). */
import { createHash } from 'node:crypto';
import { createSecureContext, rootCertificates } from 'node:tls';
import { readFile } from 'node:fs/promises';
import { FileSecretStore } from '../src/ports/file-secret-store.js';
import { certs, log, machine, save } from './lib/env.js';

const k = certs();
const t = await new FileSecretStore(k.secrets).procitaj('test-sertifikat');
const ca = await readFile(k.ca, 'utf8');
const time = async (n: number, f: () => unknown) => {
  const s = performance.now();
  for (let i = 0; i < n; i++) await f();
  return +((performance.now() - s) / n).toFixed(2);
};
const pfx = Buffer.from(t.pfx);
const all = [...rootCertificates, ca];
const out = {
  machine: machine(),
  rootCertificates: rootCertificates.length,
  secureContextWithExtraCaMs: await time(200, () => createSecureContext({ minVersion: 'TLSv1.2', pfx, passphrase: t.lozinka, ca: all })),
  secureContextDefaultCaMs: await time(200, () => createSecureContext({ minVersion: 'TLSv1.2', pfx, passphrase: t.lozinka })),
  secretReadAndHashMs: await time(200, async () => createHash('sha256').update((await new FileSecretStore(k.secrets).procitaj('test-sertifikat')).pfx).digest('hex')),
};
save('micro', out);
log(out);
