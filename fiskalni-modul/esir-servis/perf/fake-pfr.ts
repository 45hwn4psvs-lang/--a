/**
 * Lažni V-PFR preko HTTPS-a na 127.0.0.1 (samo za merenja). Semantika kao na sandbox-u: svaki POST pravi NOV račun
 * (i sa istim RequestId-em), GET po nepoznatom RequestId vraća 200 sa telom `null`.
 * Kvarovi (po POST-u): `timeoutRate` (nema odgovora; uz `signedOnFault` verovatnoću račun je ipak potpisan) i
 * `errorRate` (503, isto). Podešavanje u radu: POST /__config, /__reset; brojači: GET /__stats.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { certs, log } from './lib/env.js';

const UID = 'AB12CD34';
const cfg = {
  latencyMs: Number(process.env.PFR_LATENCY_MS ?? 2500),
  jitterMs: Number(process.env.PFR_JITTER_MS ?? 400),
  getLatencyMs: Number(process.env.PFR_GET_LATENCY_MS ?? 300),
  timeoutRate: 0,
  errorRate: 0,
  signedOnFault: 0.5,
  /** Računi čija oznaka prodaje počinje ovim uvek dobijaju 503 bez potpisa. */
  failTagPrefix: '',
};

const byRequest = new Map<string, object[]>();
const byTag = new Map<string, number>();
const c = { posts: 0, gets: 0, status: 0, timeouts: 0, errors503: 0, signed: 0, inFlight: 0, maxInFlight: 0 };
let brojac = 0;

const journal = (n: number, items: { name: string }[]) =>
  [
    '============ ФИСКАЛНИ РАЧУН ============',
    ...['100000000', 'PRIMER DOO', 'Salon', 'Ulica Primera 1, Beograd', `Касир: Perf Test`, `ЕСИР број: 000/1.0.0`],
    ...items.map((i) => `${i.name.slice(0, 40).padEnd(40, ' ')}\r\n     1.200,00          1          1.200,00`),
    '----------------------------------------',
    ...Array.from({ length: 30 }, (_, k) => `Порески ред ${k} ................ ${((n * 31 + k * 7) % 100000) / 100}`),
    '======== КРАЈ ФИСКАЛНОГ РАЧУНА =========',
  ].join('\r\n');

function sign(telo: { items: { name: string; totalAmount: number; labels: string[] }[]; invoiceType: string }): object {
  const n = ++brojac;
  c.signed++;
  const tag = /#(\S+)/.exec(telo.items[0]?.name ?? '')?.[1];
  if (tag) byTag.set(tag, (byTag.get(tag) ?? 0) + 1);
  const total = telo.items.reduce((s, i) => s + Math.round(i.totalAmount * 100), 0);
  return {
    requestedBy: UID,
    signedBy: UID,
    sdcDateTime: new Date().toISOString(),
    invoiceCounter: `${n}/${n}ПП`,
    invoiceNumber: `${UID}-${UID}-${n}-${process.pid}`,
    taxItems: [{ categoryType: 0, label: 'Ђ', amount: Math.round(total / 6) / 100, rate: 20, categoryName: 'ECAL' }],
    verificationUrl: `https://suf.example.invalid/v/?vl=${Buffer.alloc(420, n % 251).toString('base64')}`,
    journal: journal(n, telo.items),
    messages: 'Успешно',
    totalCounter: n,
    transactionTypeCounter: n,
    totalAmount: total / 100,
  };
}

const spavaj = (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
const k = certs();
const server = createServer({ key: readFileSync(k.key), cert: readFileSync(k.crt), ca: readFileSync(k.ca), requestCert: true, rejectUnauthorized: false }, (req, res) => {
  const delovi: Buffer[] = [];
  req.on('data', (d: Buffer) => delovi.push(d));
  req.on('end', () => void obradi().catch((e: unknown) => log('fake-pfr greska', String(e))));
  const odgovori = (status: number, t: string) => {
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(t) });
    res.end(t);
  };
  async function obradi(): Promise<void> {
    const p = new URL(req.url ?? '/', 'https://x').pathname;
    const telo = Buffer.concat(delovi).toString('utf8');
    if (p === '/__config') {
      Object.assign(cfg, JSON.parse(telo || '{}'));
      return odgovori(200, JSON.stringify(cfg));
    }
    if (p === '/__reset') {
      byRequest.clear();
      byTag.clear();
      Object.assign(c, { posts: 0, gets: 0, status: 0, timeouts: 0, errors503: 0, signed: 0, maxInFlight: 0 });
      return odgovori(200, '{}');
    }
    if (p === '/__stats') {
      const vise = (m: Iterable<number>) => [...m].filter((x) => x > 1).length;
      return odgovori(
        200,
        JSON.stringify({
          ...c,
          requestIds: byRequest.size,
          requestIdsWithMoreThanOneInvoice: vise([...byRequest.values()].map((x) => x.length)),
          salesSigned: byTag.size,
          salesWithMoreThanOneInvoice: vise(byTag.values()),
        }),
      );
    }
    if (p === '/api/v3/status') {
      c.status++;
      await spavaj(cfg.getLatencyMs);
      return odgovori(200, JSON.stringify({
        uid: UID, sdcDateTime: new Date().toISOString(), gsc: ['0000'],
        allTaxRates: [{ validFrom: '2020-01-01T00:00:00+01:00', groupId: 6, taxCategories: [
          { name: 'ECAL', categoryType: 0, taxRates: [{ rate: 20, label: 'Ђ' }, { rate: 10, label: 'Е' }], orderId: 1 },
          { name: 'N-TAX', categoryType: 0, taxRates: [{ rate: 0, label: 'А' }], orderId: 2 },
        ] }],
      }));
    }
    if (req.method === 'GET' && p.startsWith('/api/v3/invoices/')) {
      c.gets++;
      await spavaj(cfg.getLatencyMs);
      const prvi = byRequest.get(decodeURIComponent(p.slice('/api/v3/invoices/'.length)))?.[0];
      return odgovori(200, prvi ? JSON.stringify(prvi) : 'null');
    }
    if (req.method === 'POST' && p === '/api/v3/invoices') {
      c.posts++;
      c.inFlight++;
      c.maxInFlight = Math.max(c.maxInFlight, c.inFlight);
      try {
        const requestId = String(req.headers.requestid ?? '');
        const b = JSON.parse(telo) as Parameters<typeof sign>[0];
        const upisi = () => {
          const r = sign(b);
          byRequest.set(requestId, [...(byRequest.get(requestId) ?? []), r]);
          return r;
        };
        await spavaj(cfg.latencyMs + (Math.random() * 2 - 1) * cfg.jitterMs);
        if (cfg.failTagPrefix && (b.items[0]?.name ?? '').includes(`#${cfg.failTagPrefix}`)) {
          c.errors503++;
          return odgovori(503, '{}');
        }
        const x = Math.random();
        if (x < cfg.timeoutRate) {
          c.timeouts++;
          if (Math.random() < cfg.signedOnFault) upisi();
          return; // bez odgovora: klijent ističe
        }
        if (x < cfg.timeoutRate + cfg.errorRate) {
          c.errors503++;
          if (Math.random() < cfg.signedOnFault) upisi();
          return odgovori(503, '{}');
        }
        return odgovori(200, JSON.stringify(upisi()));
      } finally {
        c.inFlight--;
      }
    }
    return odgovori(404, '{}');
  }
});
server.keepAliveTimeout = 5000;
server.listen(Number(process.env.PFR_PORT ?? 0), '127.0.0.1', 1024, () => {
  const a = server.address();
  process.send?.({ port: typeof a === 'object' && a ? a.port : 0 });
});
process.on('disconnect', () => process.exit(0));
