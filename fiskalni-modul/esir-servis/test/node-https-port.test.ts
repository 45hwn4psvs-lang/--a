import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpGreska, type HttpGreska as TipGreske } from '@e-most/fiskalno-jezgro';
import { NodeHttpsPort, ucitajCa } from '../src/ports/node-https-port.js';

const LOZINKA = 'pfx-lozinka-za-test-8a1f';
let dir: string;
let ca: string;
let server: Server;
let url: string;
let klijentPfx: Buffer;
let nepoverljivPfx: Buffer;
let usporenje = 0;
let prekidVeze = false;
const videno: { cn?: string; pac?: string; metod?: string; putanja?: string; telo: string; requestId?: string }[] = [];

function openssl(...args: string[]): void {
  execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
}

function napraviCa(ime: string): void {
  openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${ime}.key`, '-out', `${ime}.crt`, '-days', '2', '-subj', `/CN=${ime}`, '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
}

function potpisi(ca_: string, ime: string, cn: string, ekstenzije: string): void {
  openssl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${ime}.key`, '-out', `${ime}.csr`, '-subj', `/CN=${cn}`);
  writeFileSync(join(dir, `${ime}.ext`), ekstenzije);
  openssl('x509', '-req', '-in', `${ime}.csr`, '-CA', `${ca_}.crt`, '-CAkey', `${ca_}.key`, '-CAcreateserial', '-out', `${ime}.crt`, '-days', '2', '-extfile', `${ime}.ext`);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'esir-tls-'));
  napraviCa('test-ca');
  napraviCa('tudji-ca');
  potpisi('test-ca', 'server', 'localhost', 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  potpisi('test-ca', 'klijent', 'esir-test-klijent', 'extendedKeyUsage=clientAuth\n');
  potpisi('tudji-ca', 'nepoverljiv', 'nepoverljiv-klijent', 'extendedKeyUsage=clientAuth\n');
  openssl('pkcs12', '-export', '-inkey', 'klijent.key', '-in', 'klijent.crt', '-out', 'klijent.pfx', '-passout', `pass:${LOZINKA}`);
  openssl('pkcs12', '-export', '-inkey', 'nepoverljiv.key', '-in', 'nepoverljiv.crt', '-out', 'nepoverljiv.pfx', '-passout', `pass:${LOZINKA}`);
  klijentPfx = readFileSync(join(dir, 'klijent.pfx'));
  nepoverljivPfx = readFileSync(join(dir, 'nepoverljiv.pfx'));
  ca = join(dir, 'test-ca.crt');

  server = createServer(
    { key: readFileSync(join(dir, 'server.key')), cert: readFileSync(join(dir, 'server.crt')), ca: readFileSync(ca), requestCert: true, rejectUnauthorized: true },
    (req, res) => {
      const delovi: Buffer[] = [];
      req.on('data', (d: Buffer) => delovi.push(d));
      req.on('end', () => {
        const peer = (req.socket as TLSSocket).getPeerCertificate();
        videno.push({
          cn: [peer?.subject?.CN].flat()[0],
          pac: req.headers.pac as string | undefined,
          requestId: req.headers.requestid as string | undefined,
          metod: req.method,
          putanja: req.url,
          telo: Buffer.concat(delovi).toString('utf8'),
        });
        if (prekidVeze) {
          req.socket.destroy();
          return;
        }
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        }, usporenje);
      });
    },
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `https://localhost:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

const zahtev = (p: Record<string, unknown> = {}) => ({
  metod: 'GET' as const,
  url: `${url}/api/v3/status`,
  zaglavlja: { PAC: 'LAZNI-PAK-IZ-TESTA', Accept: 'application/json' },
  tls: { pfx: klijentPfx, lozinka: LOZINKA },
  timeoutMs: 3000,
  ...p,
});

async function greska(p: Promise<unknown>): Promise<TipGreske> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpGreska);
    return e as TipGreske;
  }
  throw new Error('očekivana je greška');
}

describe('NodeHttpsPort', () => {
  it('mTLS: server vidi klijentski sertifikat, zaglavlje PAC i telo; odgovor se vraća netaknut', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    const o = await port.posalji(zahtev({ metod: 'POST', url: `${url}/api/v3/invoices`, telo: '{"a":"đ"}', zaglavlja: { PAC: 'LAZNI-PAK-IZ-TESTA', RequestId: 'abc123', 'Content-Type': 'application/json' } }));
    expect(o.status).toBe(200);
    expect(JSON.parse(o.telo)).toEqual({ ok: true });
    const v = videno.at(-1);
    expect(v).toMatchObject({ cn: 'esir-test-klijent', pac: 'LAZNI-PAK-IZ-TESTA', requestId: 'abc123', metod: 'POST', putanja: '/api/v3/invoices', telo: '{"a":"đ"}' });
  });

  it('bez klijentskog sertifikata server odbija vezu: TLS greška', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    const pre = videno.length;
    const e = await greska(port.posalji(zahtev({ tls: undefined })));
    expect(['tls', 'mreza']).toContain(e.vrsta);
    expect(videno.length).toBe(pre);
  });

  it('klijentski sertifikat nepoznatog izdavaoca: TLS greška', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    const pre = videno.length;
    const e = await greska(port.posalji(zahtev({ tls: { pfx: nepoverljivPfx, lozinka: LOZINKA } })));
    // TLS 1.3: klijent dovrši rukovanje pa tek onda primi odbijanje (alert ili reset), pa je faza konzervativno
    // posle_slanja, a vrsta tls ili mreza zavisi od toga koji signal stigne prvi.
    expect(['tls', 'mreza']).toContain(e.vrsta);
    expect(videno.length).toBe(pre); // zahtev nikad nije stigao do aplikacije
  });

  it('pogrešna lozinka .pfx: pre slanja, TLS, a lozinka se ne pojavljuje u poruci', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    const pokusaj = 'pogresna-lozinka-xyz';
    const e = await greska(port.posalji(zahtev({ tls: { pfx: klijentPfx, lozinka: pokusaj } })));
    expect(e.faza).toBe('pre_slanja');
    expect(e.vrsta).toBe('tls');
    const sve = `${e.message} ${JSON.stringify(e)} ${e.stack ?? ''}`;
    expect(sve).not.toContain(pokusaj);
    expect(sve).not.toContain(LOZINKA);
    expect(sve).not.toContain('LAZNI-PAK-IZ-TESTA');
  });

  it('neispravan sadržaj .pfx: pre slanja, TLS', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    const e = await greska(port.posalji(zahtev({ tls: { pfx: new Uint8Array([1, 2, 3]), lozinka: LOZINKA } })));
    expect(e).toMatchObject({ faza: 'pre_slanja', vrsta: 'tls' });
  });

  it('server čiji izdavalac nije poznat (bez dodatnog CA): pre slanja, TLS', async () => {
    const e = await greska(new NodeHttpsPort().posalji(zahtev()));
    expect(e).toMatchObject({ faza: 'pre_slanja', vrsta: 'tls' });
  });

  it('odbijena veza: pre slanja, mrežna greška', async () => {
    const e = await greska(new NodeHttpsPort().posalji(zahtev({ url: 'https://127.0.0.1:1/api/v3/status' })));
    expect(e).toMatchObject({ faza: 'pre_slanja', vrsta: 'mreza' });
  });

  it('nepostojeći host: pre slanja', async () => {
    const e = await greska(new NodeHttpsPort().posalji(zahtev({ url: 'https://nema-ga.invalid/api/v3/status', timeoutMs: 5000 })));
    expect(e.faza).toBe('pre_slanja');
  });

  it('rok istekao posle uspostavljene veze: posle slanja, timeout', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    usporenje = 600;
    try {
      const e = await greska(port.posalji(zahtev({ timeoutMs: 200 })));
      expect(e).toMatchObject({ faza: 'posle_slanja', vrsta: 'timeout' });
    } finally {
      usporenje = 0;
    }
  });

  it('server prekine vezu posle prijema zahteva: posle slanja', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    prekidVeze = true;
    try {
      const e = await greska(port.posalji(zahtev({ metod: 'POST', url: `${url}/api/v3/invoices`, telo: '{}' })));
      expect(e.faza).toBe('posle_slanja');
      expect(e.vrsta).toBe('mreza');
    } finally {
      prekidVeze = false;
    }
  });

  it('samo https je dozvoljen, a neispravan URL se odbija pre slanja', async () => {
    const port = new NodeHttpsPort();
    expect((await greska(port.posalji(zahtev({ url: 'http://localhost:1/x' })))).faza).toBe('pre_slanja');
    expect((await greska(port.posalji(zahtev({ url: 'nije url' })))).faza).toBe('pre_slanja');
  });

  it('ucitajCa prihvata PEM i DER', async () => {
    const pem = await ucitajCa(ca);
    expect(pem).toContain('BEGIN CERTIFICATE');
    execFileSync('openssl', ['x509', '-in', ca, '-outform', 'DER', '-out', join(dir, 'ca.der')]);
    expect(await ucitajCa(join(dir, 'ca.der'))).toContain('BEGIN CERTIFICATE');
  });
});
