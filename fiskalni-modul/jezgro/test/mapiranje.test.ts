import { describe, expect, it } from 'vitest';
import { mapirajOznaku, type TabelaPimUPU } from '../src/mapiranje/poreske-oznake.js';
import { mapirajPlacanja, zbirPlacanja, type TabelaPlacanja } from '../src/mapiranje/placanja.js';
import { VrstaPlacanja, type PoreskeStope } from '../src/domen/tipovi.js';
import { para } from '../src/domen/novac.js';

const D = new Date('2026-12-12T12:00:00Z');
const STOPE: PoreskeStope = {
  preuzeto: D,
  stope: [
    { oznaka: 'Ђ', stopa: 2000, naziv: 'О-ПДВ', kategorija: 'ECAL', vaziOd: new Date('2026-01-01') },
    { oznaka: 'Е', stopa: 1000, naziv: 'П-ПДВ', kategorija: 'ECAL', vaziOd: new Date('2026-01-01') },
    { oznaka: 'А', stopa: 0, naziv: 'Без ПДВ', kategorija: 'ECAL', vaziOd: new Date('2026-01-01') },
    { oznaka: 'Ж', stopa: 1800, naziv: 'стара', kategorija: 'ECAL', vaziOd: new Date('2020-01-01'), vaziDo: new Date('2025-01-01') },
  ],
};
const TABELA: TabelaPimUPU = { S20: 'Ђ', S10: 'Е', E: 'А', OE: 'А', Z: 'Ж' };

describe('poreske oznake', () => {
  it('mešane stope S20 + S10 + E', () => {
    const a = mapirajOznaku('Tapeta', 'S20', undefined, TABELA, STOPE, D);
    const b = mapirajOznaku('Knjiga', 'S10', undefined, TABELA, STOPE, D);
    const c = mapirajOznaku('Usluga', 'E', 'čl. 25', TABELA, STOPE, D);
    expect([a, b, c].map((r) => (r.ok ? r.stopa.oznaka : r.razlog.kod))).toEqual(['Ђ', 'Е', 'А']);
  });

  it('stavka bez oznake ide u Za pregled, nikad podrazumevano', () => {
    const r = mapirajOznaku('Lepak', undefined, undefined, TABELA, STOPE, D);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.razlog.kod).toBe('stavka_bez_stope');
  });

  it('oznaka bez para u tabeli', () => {
    const r = mapirajOznaku('X', 'S20', undefined, {}, STOPE, D);
    expect(r.ok).toBe(false);
  });

  it('istekla stopa', () => {
    const r = mapirajOznaku('Y', 'Z', 'osnov', TABELA, STOPE, D);
    expect(r.ok).toBe(false);
  });

  it('E bez osnova oslobođenja', () => {
    expect(mapirajOznaku('Usluga', 'E', ' ', TABELA, STOPE, D).ok).toBe(false);
  });
});

describe('plaćanja', () => {
  const T: TabelaPlacanja = { Cash: VrstaPlacanja.Cash, 'Kartica (banka)': VrstaPlacanja.Card, 'IPS QR': VrstaPlacanja.MobileMoney, 'Uplata na račun': VrstaPlacanja.WireTransfer };

  it('nepoznato plaćanje nikad nije Other', () => {
    const r = mapirajPlacanja([{ naziv: 'Bitcoin', iznos: para(100) }], T, 'standardni');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.razlozi[0]?.kod).toBe('nepoznato_placanje');
  });

  it('naziv bez razlike velikih slova i razmaka', () => {
    const r = mapirajPlacanja([{ naziv: '  kartica (BANKA) ', iznos: para(3020000) }], T, 'standardni');
    expect(r).toEqual({ ok: true, placanja: [{ vrsta: VrstaPlacanja.Card, iznos: 3020000 }] });
  });

  it('gotovina = dato − kusur', () => {
    const r = mapirajPlacanja([{ naziv: 'Cash', iznos: para(1000000), kusur: para(260000) }], T, 'standardni');
    expect(r.ok && r.placanja).toEqual([{ vrsta: VrstaPlacanja.Cash, iznos: 740000 }]);
  });

  it('podeljeno plaćanje se sabira po vrsti', () => {
    const r = mapirajPlacanja([{ naziv: 'Cash', iznos: para(500) }, { naziv: 'Kartica (banka)', iznos: para(700) }, { naziv: 'cash', iznos: para(300) }], T, 'standardni');
    expect(r.ok && r.placanja).toEqual([{ vrsta: VrstaPlacanja.Cash, iznos: 800 }, { vrsta: VrstaPlacanja.Card, iznos: 700 }]);
    expect(r.ok && zbirPlacanja(r.placanja)).toBe(1500);
  });

  it('režim ugostiteljstvo: kartica i instant kao gotovina, prenos ostaje', () => {
    const r = mapirajPlacanja([{ naziv: 'Kartica (banka)', iznos: para(700) }, { naziv: 'IPS QR', iznos: para(100) }, { naziv: 'Uplata na račun', iznos: para(50) }], T, 'ugostiteljstvo');
    expect(r.ok && r.placanja).toEqual([{ vrsta: VrstaPlacanja.Cash, iznos: 800 }, { vrsta: VrstaPlacanja.WireTransfer, iznos: 50 }]);
  });

  it('kusur kod kartice je neslaganje', () => {
    const r = mapirajPlacanja([{ naziv: 'Kartica (banka)', iznos: para(700), kusur: para(10) }], T, 'standardni');
    expect(!r.ok && r.razlozi[0]?.kod).toBe('neslaganje_iznosa');
  });
});
