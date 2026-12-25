import { zastitiProces } from '../ports/redakcija.js';
import { pokreniMigracije } from './migrate.js';

zastitiProces();

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('MIGRATION_DATABASE_URL nije postavljen (veza kao vlasnik šeme, ne kao esir_app).');
  process.exit(2);
}
const r = await pokreniMigracije(url);
console.log(`migracije: primenjeno ${r.primenjene.length}, preskočeno ${r.preskocene.length}`);
