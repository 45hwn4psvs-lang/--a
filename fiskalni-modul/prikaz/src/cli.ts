import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { KodnaStrana } from './escpos.js';
import type { Dodaci, PfrOdgovor, Transakcija, VrstaRacuna } from './racun.js';
import { prikazi } from './render.js';

const UPOTREBA =
  'npm run render -- <response.json> <outDir> [--type Normal|Proforma|Copy|Training|Advance] ' +
  '[--transaction Sale|Refund] [--reklama "tekst"] [--no-signature] [--electronic] [--codepage cp1251|cp1250|cp866]';

async function main(): Promise<void> {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      type: { type: 'string' },
      transaction: { type: 'string' },
      reklama: { type: 'string' },
      'no-signature': { type: 'boolean' },
      electronic: { type: 'boolean' },
      codepage: { type: 'string' },
    },
  });
  const [ulaz, izlaz] = positionals;
  if (!ulaz || !izlaz) throw new Error(UPOTREBA);
  if (v.codepage && !['cp1251', 'cp1250', 'cp866'].includes(v.codepage)) throw new Error(UPOTREBA);

  // npm run menja radni folder; relativne putanje računamo od mesta poziva.
  const osnova = process.env.INIT_CWD ?? process.cwd();
  const json = JSON.parse(await readFile(resolve(osnova, ulaz), 'utf8')) as PfrOdgovor & Dodaci;
  const dodaci: Dodaci = {
    ...json,
    ...(v.type && { invoiceType: v.type as VrstaRacuna }),
    ...(v.transaction && { transactionType: v.transaction as Transakcija }),
    ...(v.reklama !== undefined && { reklama: v.reklama }),
    ...(v['no-signature'] && { potpisKupca: false }),
    ...(v.electronic && { dostava: 'electronic' as const }),
  };
  const p = await prikazi(json, dodaci, v.codepage ? { escpos: { kodnaStrana: v.codepage as KodnaStrana } } : {});

  const folder = resolve(osnova, izlaz);
  await mkdir(folder, { recursive: true });
  const fajlovi: [string, string | Buffer][] = [
    ['receipt.html', p.html],
    ['receipt.pdf', p.pdf],
    ['receipt-58.png', p.png58],
    ['receipt-80.png', p.png80],
    ['receipt.txt', p.txt],
    ['receipt-58.escpos', p.escpos58],
    ['receipt-80.escpos', p.escpos80],
  ];
  for (const [ime, sadrzaj] of fajlovi) {
    await writeFile(join(folder, ime), sadrzaj);
    console.log(join(folder, ime));
  }
  for (const u of p.upozorenja) console.warn(`UPOZORENJE: ${u}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
