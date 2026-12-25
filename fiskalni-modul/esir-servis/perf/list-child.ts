/** Jedno pozivanje FiscalService.lista puta (PgSkladiste.pretrazi, prva strana) u zasebnom procesu. */
import { Db } from '../src/db/db.js';
import { PgSkladiste } from '../src/ports/pg-skladiste.js';
import { url } from './lib/env.js';

const [database, org] = process.argv.slice(2) as [string, string];
const db = new Db({ connectionString: url('esir_app', database), max: 2 });
let peak = 0;
const tick = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 20);
const t = performance.now();
const r = await new PgSkladiste(db, org, 'sandbox').pretrazi({}, { od: 0, broj: 50 });
clearInterval(tick);
peak = Math.max(peak, process.memoryUsage().rss);
process.stdout.write(JSON.stringify({ ms: Math.round(performance.now() - t), peakRssMB: Math.round(peak / 2 ** 20), total: r.ukupno }) + '\n');
await db.zatvori();
