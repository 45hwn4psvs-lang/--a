import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpGreska, type HttpGreska as TipGreske } from '@e-most/fiskalno-jezgro';
import { NodeHttpsPort, ucitajCa } from '../src/ports/node-https-port.js';
import { OID_VPFR_URL, vpfrUrlIzSertifikata } from '../src/ports/pfx-sertifikat.js';

const LOZINKA = 'pfx-lozinka-za-test-8a1f';
let dir: string;
let ca: string;
let server: Server;
let url: string;
let klijentPfx: Buffer;
let nepoverljivPfx: Buffer;
let usporenje = 0;
let prekidVeze = false;
/** Odgovor koji stalno curi po bajt: veza nikad nije neaktivna. */
let curenje = false;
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
        if (curenje) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          const t = setInterval(() => res.write(' '), 50);
          res.on('close', () => clearInterval(t));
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

  it('rok je ukupan: odgovor koji stalno curi se prekida (posle slanja)', async () => {
    const port = new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)] });
    curenje = true;
    try {
      const e = await greska(port.posalji(zahtev({ timeoutMs: 400 })));
      expect(e).toMatchObject({ faza: 'posle_slanja', vrsta: 'timeout' });
    } finally {
      curenje = false;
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

describe('NodeHttpsPort kroz HTTPS_PROXY (CONNECT tunel)', () => {
  let proxy: HttpServer;
  let proxyUrl: string;
  let ponasanje: 'ok' | '503' | 'spor' = 'ok';
  const tuneli: string[] = [];
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    proxy = createHttpServer();
    proxy.on('connect', (req, klijent: Socket, glava: Buffer) => {
      sockets.add(klijent);
      klijent.on('error', () => undefined);
      tuneli.push(req.url ?? '');
      if (ponasanje === '503') {
        klijent.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        return;
      }
      setTimeout(
        () => {
          const [host, port] = (req.url ?? '').split(':');
          const cilj = connect(Number(port), host, () => {
            klijent.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            cilj.write(glava);
            cilj.pipe(klijent);
            klijent.pipe(cilj);
          });
          sockets.add(cilj);
          cilj.on('error', () => klijent.destroy());
        },
        ponasanje === 'spor' ? 500 : 0,
      );
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const s of sockets) s.destroy();
    await new Promise((r) => proxy.close(r));
  });

  const port = async (): Promise<NodeHttpsPort> => new NodeHttpsPort({ dodatniCa: [await ucitajCa(ca)], proxyEnv: { HTTPS_PROXY: proxyUrl } });
  const post = (p: Record<string, unknown> = {}) => zahtev({ metod: 'POST', url: `${url}/api/v3/invoices`, telo: '{}', ...p });

  it('mTLS i zaglavlja prolaze kroz tunel', async () => {
    const pre = tuneli.length;
    const o = await (await port()).posalji(post());
    expect(o.status).toBe(200);
    expect(tuneli.length).toBe(pre + 1);
    expect(videno.at(-1)).toMatchObject({ cn: 'esir-test-klijent', pac: 'LAZNI-PAK-IZ-TESTA', telo: '{}' });
  });

  it('rok posle rukovanja je posle_slanja (rukovanje je završeno pre nego što socket stigne)', async () => {
    usporenje = 600;
    try {
      const e = await greska((await port()).posalji(post({ timeoutMs: 300 })));
      expect(e).toMatchObject({ faza: 'posle_slanja', vrsta: 'timeout' });
    } finally {
      usporenje = 0;
    }
  });

  it('prekid veze posle prijema zahteva je posle_slanja', async () => {
    prekidVeze = true;
    try {
      expect((await greska((await port()).posalji(post()))).faza).toBe('posle_slanja');
    } finally {
      prekidVeze = false;
    }
  });

  it('proxy odbija tunel: pre_slanja, a adresa proxy-ja nije u poruci', async () => {
    ponasanje = '503';
    try {
      const e = await greska((await port()).posalji(post()));
      expect(e).toMatchObject({ faza: 'pre_slanja', vrsta: 'mreza' });
      expect(e.message).toContain('503');
      expect(e.message).not.toContain('127.0.0.1');
    } finally {
      ponasanje = 'ok';
    }
  });

  it('rok tokom uspostavljanja tunela: pre_slanja, i zahtev ni kasnije ne stiže', async () => {
    ponasanje = 'spor';
    const pre = videno.length;
    try {
      const e = await greska((await port()).posalji(post({ timeoutMs: 150 })));
      expect(e).toMatchObject({ faza: 'pre_slanja', vrsta: 'timeout' });
      await new Promise((r) => setTimeout(r, 700));
      expect(videno.length).toBe(pre);
    } finally {
      ponasanje = 'ok';
    }
  });

  it('nepoznat izdavalac servera i pogrešna lozinka .pfx kroz tunel: pre_slanja, TLS', async () => {
    const bezCa = new NodeHttpsPort({ proxyEnv: { HTTPS_PROXY: proxyUrl } });
    expect(await greska(bezCa.posalji(post()))).toMatchObject({ faza: 'pre_slanja', vrsta: 'tls' });
    expect(await greska((await port()).posalji(post({ tls: { pfx: klijentPfx, lozinka: 'pogresna' } })))).toMatchObject({ faza: 'pre_slanja', vrsta: 'tls' });
  });
});

describe('adresa V-PFR-a iz sertifikata', () => {
  it('čita ekstenziju OID 1.3.6.1.4.1.49952.5.8.7; bez nje vraća undefined', () => {
    potpisi('test-ca', 'sa-oid', 'sa-oid', `extendedKeyUsage=clientAuth\n${OID_VPFR_URL}=ASN1:UTF8String:https://vsdc.suf.purs.gov.rs/\n`);
    openssl('pkcs12', '-export', '-inkey', 'sa-oid.key', '-in', 'sa-oid.crt', '-out', 'sa-oid.pfx', '-passout', `pass:${LOZINKA}`);
    expect(vpfrUrlIzSertifikata(readFileSync(join(dir, 'sa-oid.pfx')), LOZINKA)).toBe('https://vsdc.suf.purs.gov.rs/');
    expect(vpfrUrlIzSertifikata(klijentPfx, LOZINKA)).toBeUndefined();
  });
});
