import { Inject, Injectable } from '@nestjs/common';
import { para, parseDinari, type Clock, type PimOznaka, type UplataAvansa, type ZapisRacuna } from '@e-most/fiskalno-jezgro';
import { CLOCK } from '../app/tokens.js';
import type { OrgFiscal, ProdajnoMesto } from '../fiskal/fiscal-factory.js';
import type { Autentifikacija } from '../tenancy/api-keys.js';
import { ApiProblem } from './errors.js';
import { IdempotencyService, type Ishod, type Plan } from './idempotency.service.js';
import { kupacJezgra } from './kupac.js';
import {
  KANALI,
  placanjaPrimljena,
  placanjaRefundacijeIzTela,
  placanjaZahteva,
  porudzbinaIzIda,
  prikaziLanac,
  zahtevJezgra,
} from './mapiranje.js';
import { ReceiptsService } from './receipts.service.js';
import type { AvansApi, LanacApi, OtvaranjeAvansaApi, PovracajAvansaApi, UplataAvansaApi, ZatvaranjeApi, ZatvaranjeAvansaApi } from './schemas.js';

/** Dozvoljeno odstupanje sata klijenta za `paid_at`. */
const ODSTUPANJE_SATA_MS = 5 * 60_000;
/** Najstarija uplata prenosom koja se još fiskalizuje sa ranijim `paid_at` (izvod stiže sa zakašnjenjem). */
const NAJSTARIJI_PRENOS_MS = 5 * 24 * 60 * 60_000;

function poOznakama(s: OtvaranjeAvansaApi['specification']): { oznake: PimOznaka[]; specifikacija: Partial<Record<PimOznaka, ReturnType<typeof para>>>; iznos: ReturnType<typeof para> } {
  const specifikacija: Partial<Record<PimOznaka, ReturnType<typeof para>>> = {};
  let zbir = 0;
  for (const red of s) {
    const iznos = parseDinari(red.amount);
    if (specifikacija[red.tax_category] !== undefined) throw new ApiProblem(422, 'specification_mismatch', `Oznaka ${red.tax_category} je navedena dvaput.`);
    if (iznos <= 0) throw new ApiProblem(422, 'zero_amount', 'Iznos po oznaci mora biti veći od nule.');
    specifikacija[red.tax_category] = iznos;
    zbir += iznos;
  }
  return { oznake: s.map((r) => r.tax_category), specifikacija, iznos: para(zbir) };
}

/** Avansni lanac porudžbine: AP (više uplata) → AR → PP, ili povraćaj avansa. Pravila lanca su u jezgru. */
@Injectable()
export class AdvancesService {
  constructor(
    @Inject(ReceiptsService) private readonly racuni: ReceiptsService,
    @Inject(IdempotencyService) private readonly idempotencija: IdempotencyService,
    @Inject(CLOCK) private readonly sat: Clock,
  ) {}

  async otvori(auth: Autentifikacija, idemKljuc: string, b: OtvaranjeAvansaApi): Promise<Ishod<AvansApi>> {
    const fiscal = this.racuni.fiscal(auth);
    await this.racuni.trebaMesto(fiscal, b.sales_point_id);
    const plan = this.planUplate(fiscal, auth, idemKljuc, b, b.sales_point_id, b.order_ref, true);
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: 'advance.open', telo: b }, plan);
  }

  async uplati(auth: Autentifikacija, idemKljuc: string, chainId: string, b: UplataAvansaApi): Promise<Ishod<AvansApi>> {
    const fiscal = this.racuni.fiscal(auth);
    const { porudzbina, mesto } = await this.lanac(fiscal, chainId);
    const plan = this.planUplate(fiscal, auth, idemKljuc, b, mesto.mesto.id, porudzbina, false);
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: 'advance.payment', chainId, telo: b }, plan);
  }

  async zatvori(auth: Autentifikacija, idemKljuc: string, chainId: string, b: ZatvaranjeAvansaApi): Promise<Ishod<ZatvaranjeApi>> {
    const fiscal = this.racuni.fiscal(auth);
    const { porudzbina, mesto } = await this.lanac(fiscal, chainId);
    const kljuc = this.racuni.kljucJezgra(auth, idemKljuc);
    const zahtev = (vreme: Date) => zahtevJezgra(b, kljuc, mesto.mesto.id, vreme, porudzbina, true, true);
    zahtev(this.sat.sad()); // samo provera iznosa i kupca
    // Nazivi avansa bez sačuvanog naziva (uvezen lanac) čitaju se iz PIM tabele mesta lanca.
    fiscal.zaAvans(mesto.mesto.id);

    // Jezgro je idempotentno po ovom ključu: ponovljen zahtev vraća iste račune, ili šalje konačni koji nedostaje.
    const izvrsi = async (vreme: Date): Promise<Ishod<ZatvaranjeApi> & { zapisId: string }> => {
      const postojao = (await fiscal.skladiste.poKljucu(`${kljuc}:konacni`)) !== undefined;
      if (!postojao) this.racuni.zahtevajEsirBroj(auth);
      const zapisi = await this.racuni.saDetaljima(fiscal, () => fiscal.service.zatvoriAvans(porudzbina, { zahtev: zahtev(vreme), poslednji: b.last }));
      const prikazi = async (z: ZapisRacuna | undefined) => {
        if (!z) return null;
        const { copy: _kopija, ...racun } = await this.racuni.prikazi(fiscal, auth, z);
        return racun;
      };
      return {
        zapisId: (zapisi[0] as ZapisRacuna).id,
        ponovljen: postojao,
        odgovor: {
          object: 'advance_close',
          advance_refund: await prikazi(zapisi.find((z) => z.ulogaULancu === 'zatvaranje')),
          final_receipt: await prikazi(zapisi.find((z) => z.ulogaULancu === 'konacni')),
          chain: await this.stanje(fiscal, porudzbina),
        },
      };
    };
    const plan: Plan<ZatvaranjeApi> = {
      kljucevi: [`${kljuc}:refundacija`, `${kljuc}:konacni`],
      nastavljiva: true,
      izvrsi,
      ponovi: async (_zapisId, vreme) => (await izvrsi(vreme)).odgovor,
    };
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: 'advance.close', chainId, telo: b }, plan);
  }

  async vrati(auth: Autentifikacija, idemKljuc: string, chainId: string, b: PovracajAvansaApi): Promise<Ishod<AvansApi>> {
    const fiscal = this.racuni.fiscal(auth);
    const { porudzbina, mesto } = await this.lanac(fiscal, chainId);
    const kljuc = this.racuni.kljucJezgra(auth, idemKljuc);
    const kupac = kupacJezgra(b.buyer, { dozvoljenoPolje: false });
    const placanja = placanjaRefundacijeIzTela(b);
    fiscal.zaAvans(mesto.mesto.id);
    let poOznaci: Record<string, ReturnType<typeof para>> | undefined;
    if (b.specification) {
      // Jezgro vodi lanac po oznaci stope sa PFR-a; API prima PIM oznaku kao i pri uplati.
      poOznaci = {};
      for (const [pim, iznos] of Object.entries(poOznakama(b.specification).specifikacija)) {
        const oznaka = (mesto.pim as Record<string, string | undefined>)[pim];
        if (!oznaka) throw new ApiProblem(422, 'specification_mismatch', `Prodajno mesto nema poresku oznaku za ${pim}.`);
        poOznaci[oznaka] = para((poOznaci[oznaka] ?? 0) + iznos);
      }
    }
    const plan = this.planAvansa(fiscal, auth, kljuc, porudzbina, () =>
      fiscal.service.vratiAvans(porudzbina, {
        kljuc,
        kupac,
        ...(poOznaci ? { poOznaci } : {}),
        ...(placanja ? { placanja } : {}),
        ...(b.cashier ? { kasir: b.cashier } : {}),
      }),
    );
    return this.idempotencija.izvedi(auth, fiscal, idemKljuc, { radnja: 'advance.refund', chainId, telo: b }, plan);
  }

  private planUplate(
    fiscal: OrgFiscal,
    auth: Autentifikacija,
    idemKljuc: string,
    b: UplataAvansaApi,
    mestoId: string,
    porudzbina: string,
    prva: boolean,
  ): Plan<AvansApi> {
    const kljuc = this.racuni.kljucJezgra(auth, idemKljuc);
    const { oznake, specifikacija, iznos } = poOznakama(b.specification);
    if (placanjaPrimljena(b.payments) !== BigInt(iznos)) {
      throw new ApiProblem(422, 'payment_mismatch', 'Zbir plaćanja (umanjen za kusur) mora biti jednak zbiru specification.');
    }
    const uplaceno = b.paid_at ? new Date(b.paid_at) : undefined;
    if (uplaceno && uplaceno.getTime() > this.sat.sad().getTime() + ODSTUPANJE_SATA_MS) {
      throw new ApiProblem(422, 'invalid_paid_at', 'paid_at ne može biti u budućnosti.');
    }
    const kupac = b.buyer ? kupacJezgra(b.buyer, { dozvoljenoPolje: false }) : undefined;
    const uplata = (vreme: Date): UplataAvansa => ({
      kljuc,
      prodavnica: mestoId,
      kanal: KANALI[b.channel],
      porudzbina,
      vremeOdluke: vreme,
      kasir: b.cashier,
      placanja: placanjaZahteva(b.payments),
      iznos,
      oznakeStavki: oznake,
      specifikacija,
      ...(b.location ? { lokacija: b.location } : {}),
      ...(b.deo ? { deo: b.deo } : {}),
      ...(kupac ? { kupac } : {}),
      ...(b.order_total ? { ukupnoPorudzbine: parseDinari(b.order_total) } : {}),
      ...(b.note ? { napomena: b.note } : {}),
      ...(uplaceno ? { posTime: uplaceno } : {}),
    });
    fiscal.zaAvans(mestoId);
    return this.planAvansa(fiscal, auth, kljuc, porudzbina, (vreme) => {
      // Prema vremenu prvog prijema, pa i ponovljen zahtev prolazi isto. TODO(pravno): rok za prenos.
      if (uplaceno && vreme.getTime() - uplaceno.getTime() > ODSTUPANJE_SATA_MS) {
        if (b.payments.some((p) => p.method !== 'wire_transfer') || vreme.getTime() - uplaceno.getTime() > NAJSTARIJI_PRENOS_MS) {
          throw new ApiProblem(422, 'invalid_paid_at', 'paid_at u prošlosti dozvoljen je samo za wire_transfer, najviše 5 dana unazad.');
        }
      }
      return prva ? fiscal.service.otvoriAvans(uplata(vreme)) : fiscal.service.dodajUplatu(uplata(vreme));
    });
  }

  private planAvansa(
    fiscal: OrgFiscal,
    auth: Autentifikacija,
    kljuc: string,
    porudzbina: string,
    posao: (vreme: Date) => Promise<ZapisRacuna>,
  ): Plan<AvansApi> {
    const odgovor = async (z: ZapisRacuna): Promise<AvansApi> => ({
      ...(await this.racuni.prikazi(fiscal, auth, z)),
      chain: await this.stanje(fiscal, porudzbina),
    });
    return {
      kljucevi: [kljuc],
      ponovi: async (zapisId) => ({ ...(await this.racuni.ponovi(fiscal, auth, zapisId)), chain: await this.stanje(fiscal, porudzbina) }),
      izvrsi: async (vreme) => {
        this.racuni.zahtevajEsirBroj(auth);
        const z = await this.racuni.saDetaljima(fiscal, () => posao(vreme));
        return { zapisId: z.id, odgovor: await odgovor(z), ponovljen: z.kljuc !== kljuc };
      },
    };
  }

  /** Lanac ovog okruženja i njegovo prodajno mesto (sledeći dokumenti idu na isto mesto). */
  private async lanac(fiscal: OrgFiscal, chainId: string): Promise<{ porudzbina: string; mesto: ProdajnoMesto }> {
    const porudzbina = porudzbinaIzIda(chainId);
    const avans = porudzbina ? await fiscal.service.avans(porudzbina) : undefined;
    const mesto = avans && (await fiscal.mesta()).find((m) => m.mesto.id === avans.lanac.fiskalnoMestoId);
    if (!porudzbina || !mesto) throw new ApiProblem(404, 'chain_not_found', 'Avansni lanac nije pronađen (ili prvi avans još nije izdat).');
    return { porudzbina, mesto };
  }

  private async stanje(fiscal: OrgFiscal, porudzbina: string): Promise<LanacApi> {
    const avans = await fiscal.service.avans(porudzbina);
    return prikaziLanac(porudzbina, avans, await fiscal.skladiste.javniIdovi((avans?.duplikati ?? []).map((d) => d.id)));
  }
}
