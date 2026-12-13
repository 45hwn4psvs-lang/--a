import { izBigInt, type Para } from '../domen/novac.js';
import { VrstaPlacanja, type Placanje, type RazlogZaPregled } from '../domen/tipovi.js';
import type { PlacanjeZahteva } from '../domen/zahtev.js';

/** Tabela iz podešavanja (CN 1.3): naziv iz prodavnice → vrsta plaćanja na računu. */
export type TabelaPlacanja = Record<string, VrstaPlacanja>;

/**
 * standardni: svaka vrsta svoja.
 * ugostiteljstvo: kartica, ček i instant idu kao gotovina (CN 1.3). TODO(pravno): potvrditi.
 */
export type RezimPlacanja = 'standardni' | 'ugostiteljstvo';

export type RezultatPlacanja = { ok: true; placanja: Placanje[] } | { ok: false; razlozi: RazlogZaPregled[] };

const KAO_GOTOVINA = new Set([VrstaPlacanja.Card, VrstaPlacanja.Check, VrstaPlacanja.MobileMoney]);

const kljuc = (naziv: string) => naziv.trim().toLocaleLowerCase('sr-Latn');

export function mapirajPlacanja(placanja: PlacanjeZahteva[], tabela: TabelaPlacanja, rezim: RezimPlacanja): RezultatPlacanja {
  const normalizovana = new Map<string, VrstaPlacanja>();
  for (const [naziv, vrsta] of Object.entries(tabela)) normalizovana.set(kljuc(naziv), vrsta);

  const razlozi: RazlogZaPregled[] = [];
  const zbir = new Map<VrstaPlacanja, bigint>();
  for (const p of placanja) {
    let vrsta = normalizovana.get(kljuc(p.naziv));
    if (vrsta === undefined) {
      razlozi.push({ kod: 'nepoznato_placanje', detalj: `Način plaćanja „${p.naziv}“ nije povezan sa vrstom plaćanja na računu.` });
      continue;
    }
    const kusur = BigInt(p.kusur ?? 0);
    if (kusur !== 0n && vrsta !== VrstaPlacanja.Cash) {
      razlozi.push({ kod: 'neslaganje_iznosa', detalj: `Kusur postoji samo kod gotovine, a „${p.naziv}“ nije gotovina.` });
      continue;
    }
    if (rezim === 'ugostiteljstvo' && KAO_GOTOVINA.has(vrsta)) vrsta = VrstaPlacanja.Cash;
    const iznos = BigInt(p.iznos) - kusur;
    zbir.set(vrsta, (zbir.get(vrsta) ?? 0n) + iznos);
  }
  if (razlozi.length) return { ok: false, razlozi };
  const rezultat: Placanje[] = [...zbir.entries()]
    .sort(([a], [b]) => a - b)
    .map(([vrsta, iznos]) => ({ vrsta, iznos: izBigInt(iznos) }));
  return { ok: true, placanja: rezultat };
}

export function zbirPlacanja(placanja: Placanje[]): Para {
  return izBigInt(placanja.reduce((z, p) => z + BigInt(p.iznos), 0n));
}
