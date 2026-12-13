import { FiskalnaGreska } from '../domen/greske.js';
import type { FiskalnoMesto, MinimaxMesto } from '../domen/fiskalno-mesto.js';
import { pomnozi } from '../domen/kolicina.js';
import { izBigInt } from '../domen/novac.js';
import type { ZahtevZaRacun } from '../domen/zahtev.js';
import type { IshodPoziva, IshodProvere, RezultatPFR } from '../pfr/pfr-connector.js';
import type { IzdatUMinimaxu, MinimaxPort } from '../portovi/minimax.js';
import type { OpcijeSastavljanja, PripremljenRacun, Tabele } from '../racun/sastavljanje.js';
import { proveriDoPare } from '../racun/provera-iznosa.js';
import type { FiscalProvider, RezultatPripreme, StanjeVeze } from './fiscal-provider.js';

function samoMinimax(m: FiskalnoMesto): MinimaxMesto {
  if (m.sistem !== 'minimax') throw new FiskalnaGreska('NEPOZNATO_MESTO', `Mesto ${m.id} ne izdaje kroz Minimax.`);
  return m;
}

/** Minimax ne daje porez po oznaci ni žurnal: zapis ima isti oblik, sa onim što postoji. */
export function rezultatIzMinimaxa(r: IzdatUMinimaxu): RezultatPFR & { brojUMinimaxu?: string } {
  return {
    pfrBroj: r.pfrBroj,
    brojac: r.pfrBroj.split('-').at(-1) ?? '',
    sdcDateTime: r.vreme,
    ukupno: r.ukupno,
    porezi: [],
    verificationUrl: r.verificationUrl ?? '',
    journal: r.journal ?? '',
    ...(r.brojUMinimaxu ? { brojUMinimaxu: r.brojUMinimaxu } : {}),
  };
}

/**
 * Tanak omotač oko `MinimaxPort`: Minimax sam preslikava oznake i plaćanja (kao danas);
 * jezgro samo proverava zbir do pare i vodi isti zapis, stanja i outbox.
 */
export class MinimaxProvider implements FiscalProvider {
  readonly sistem = 'minimax' as const;
  constructor(private readonly port: MinimaxPort) {}

  async pripremi(zahtev: ZahtevZaRacun, _mesto: FiskalnoMesto, _tabele: Tabele, opcije: OpcijeSastavljanja): Promise<RezultatPripreme> {
    const stavke = zahtev.stavke.map((s) => ({
      naziv: s.naziv,
      kolicina: s.kolicina,
      cena: s.cena,
      ukupno: pomnozi(s.kolicina, s.cena),
      oznake: [],
      ...(s.sifra ? { sifra: s.sifra } : {}),
      ...(s.gtin ? { gtin: s.gtin } : {}),
    }));
    const bruto = stavke.reduce((z, s) => z + BigInt(s.ukupno), 0n);
    const ukupno = izBigInt(bruto - BigInt(zahtev.popust ?? 0));
    const r = proveriDoPare(ukupno, zahtev.ocekivaniIznos, 'Zbir stavki');
    if (r) return { ok: false, razlozi: [r] };
    const racun: PripremljenRacun = {
      vrsta: opcije.vrsta,
      transakcija: opcije.transakcija,
      stavke,
      placanja: [],
      ukupno,
      porezi: [],
      kasir: zahtev.kasir,
      ...(zahtev.kupac ? { kupac: zahtev.kupac } : {}),
      ...(opcije.referenca ? { referenca: opcije.referenca } : {}),
      ...(zahtev.napomena ? { napomena: zahtev.napomena } : {}),
    };
    return { ok: true, racun };
  }

  async izdaj(mesto: FiskalnoMesto, _racun: PripremljenRacun, requestId: string, zahtev: ZahtevZaRacun): Promise<IshodPoziva> {
    const i = await this.port.izdaj(samoMinimax(mesto), zahtev, requestId);
    if (i.klasa !== 'IZDAT') return { klasa: i.klasa, poruka: i.poruka };
    return { klasa: 'IZDAT', rezultat: rezultatIzMinimaxa(i.racun) };
  }

  async proveri(mesto: FiskalnoMesto, requestId: string): Promise<IshodProvere> {
    const p = await this.port.proveri(samoMinimax(mesto), requestId);
    return p.klasa === 'NADJEN' ? { klasa: 'NADJEN', rezultat: rezultatIzMinimaxa(p.racun) } : p;
  }

  async proveriVezu(mesto: FiskalnoMesto): Promise<StanjeVeze> {
    const s = await this.port.status(samoMinimax(mesto));
    return s.greska !== undefined ? { ok: s.ok, greska: s.greska } : { ok: s.ok };
  }
}
