import type { AvansniLanac } from '../domen/avans.js';
import { FiskalnaGreska } from '../domen/greske.js';
import type { PoreskeStope, StanjeObrade } from '../domen/tipovi.js';
import type { ZapisRacuna, ZapisToka } from '../domen/zapis.js';
import type { Rezervacija, Skladiste } from '../portovi/skladiste.js';
import { Brava, kanonskiJson } from '../servis/idempotentnost.js';
import { odgovaraFilteru, vremeZapisa, type FilterRacuna, type RezultatPretrage, type Stranica } from '../servis/pretraga.js';

const kopija = <T>(v: T): T => structuredClone(v);

/** Skladište u memoriji: za testove i kao uzor implementacije nad bazom. */
export class MemorijskoSkladiste implements Skladiste {
  private readonly kljucevi = new Map<string, { hesTela: string; zapisId: string }>();
  private readonly zapisi = new Map<string, ZapisRacuna>();
  private readonly dnevnik: ZapisToka[] = [];
  private readonly stopeMesta = new Map<string, PoreskeStope>();
  private readonly lanci = new Map<string, AvansniLanac>();
  private readonly brava = new Brava();

  zakljucano<T>(predmet: string, posao: () => Promise<T>): Promise<T> {
    return this.brava.uRedu(predmet, posao);
  }

  async rezervisiKljuc(kljuc: string, hesTela: string, zapisId: string): Promise<Rezervacija> {
    // Bez `await` pre provere: u jednoj niti je ovo atomično (u bazi: jedinstven ključ).
    const r = this.kljucevi.get(kljuc);
    if (r) return { nov: false, zapisId: r.zapisId, hesTela: r.hesTela };
    this.kljucevi.set(kljuc, { hesTela, zapisId });
    return { nov: true };
  }

  async sacuvaj(z: ZapisRacuna, tok: ZapisToka[] = []): Promise<void> {
    const stari = this.zapisi.get(z.id);
    const ocekivana = stari ? stari.verzija + 1 : 1;
    if (z.verzija !== ocekivana) {
      throw new FiskalnaGreska('KONFLIKT_VERZIJE', `Zapis ${z.id}: verzija ${z.verzija}, očekivana ${ocekivana}.`);
    }
    if (stari?.rezultat && kanonskiJson(stari.rezultat) !== kanonskiJson(z.rezultat)) {
      throw new FiskalnaGreska('NEPROMENLJIV_ZAPIS', `Zapis ${z.id} već ima PFR broj.`);
    }
    this.zapisi.set(z.id, kopija(z));
    this.dnevnik.push(...kopija(tok));
  }

  async procitaj(id: string): Promise<ZapisRacuna | undefined> {
    const z = this.zapisi.get(id);
    return z && kopija(z);
  }

  async poKljucu(kljuc: string): Promise<ZapisRacuna | undefined> {
    const r = this.kljucevi.get(kljuc);
    const z = r && (await this.procitaj(r.zapisId));
    if (z?.kljuc === kljuc) return z;
    for (const x of this.zapisi.values()) if (x.kljuc === kljuc) return kopija(x);
    return undefined;
  }

  async nedovrseni(): Promise<ZapisRacuna[]> {
    const dovrseni = new Set(this.dnevnik.filter((t) => t.dogadjaj === 'dovrsen').map((t) => t.zapisId));
    return [...this.zapisi.values()].filter((z) => z.stanje === 'FISCALIZED' && !dovrseni.has(z.id)).map(kopija);
  }

  async poPorudzbini(porudzbina: string): Promise<ZapisRacuna[]> {
    return kopija([...this.zapisi.values()].filter((z) => z.porudzbina === porudzbina));
  }

  async poPfrBroju(pfrBroj: string): Promise<ZapisRacuna | undefined> {
    for (const z of this.zapisi.values()) if (z.rezultat?.pfrBroj === pfrBroj) return kopija(z);
    return undefined;
  }

  async poOriginalu(originalId: string): Promise<ZapisRacuna[]> {
    return [...this.zapisi.values()].filter((z) => z.originalId === originalId).map(kopija);
  }

  async poLancu(lanacId: string): Promise<ZapisRacuna[]> {
    return [...this.zapisi.values()].filter((z) => z.lanacId === lanacId).map(kopija);
  }

  async uStanju(stanja: StanjeObrade[]): Promise<ZapisRacuna[]> {
    return [...this.zapisi.values()].filter((z) => stanja.includes(z.stanje)).map(kopija);
  }

  async sviZapisi(): Promise<ZapisRacuna[]> {
    return [...this.zapisi.values()].map(kopija);
  }

  async pretrazi(filter: FilterRacuna, stranica: Stranica = { od: 0, broj: 50 }): Promise<RezultatPretrage> {
    const redosled = (a: { t: number; id: string }, b: { t: number; id: string }): number => b.t - a.t || b.id.localeCompare(a.id);
    const kljuc = (z: ZapisRacuna) => ({ t: vremeZapisa(z).getTime(), id: z.id });
    const svi = [...this.zapisi.values()].filter((z) => odgovaraFilteru(z, filter)).sort((a, b) => redosled(kljuc(a), kljuc(b)));
    let od = 0;
    if (stranica.posle !== undefined) {
      const [t, id = ''] = stranica.posle.split('|');
      const kursor = { t: Number(t), id };
      const i = svi.findIndex((z) => redosled(kljuc(z), kursor) > 0);
      od = i < 0 ? svi.length : i;
    }
    od += stranica.od;
    const strana = svi.slice(od, od + stranica.broj);
    const poslednji = strana.at(-1);
    return {
      zapisi: strana.map(kopija),
      ukupno: stranica.bezUkupno ? 0 : svi.length,
      ...(poslednji && od + strana.length < svi.length ? { sledeca: `${vremeZapisa(poslednji).getTime()}|${poslednji.id}` } : {}),
    };
  }

  async dodajTok(t: ZapisToka): Promise<void> {
    this.dnevnik.push(kopija(t));
  }

  async dodajTokJednom(t: ZapisToka): Promise<boolean> {
    // Bez `await` pre provere: u jednoj niti je ovo atomično.
    if (this.dnevnik.some((x) => x.dogadjaj === t.dogadjaj && x.detalj === t.detalj)) return false;
    this.dnevnik.push(kopija(t));
    return true;
  }

  async tok(zapisId: string): Promise<ZapisToka[]> {
    return this.dnevnik.filter((t) => t.zapisId === zapisId).map(kopija);
  }

  async stope(mestoId: string): Promise<PoreskeStope | undefined> {
    const s = this.stopeMesta.get(mestoId);
    return s && kopija(s);
  }

  async sacuvajStope(mestoId: string, s: PoreskeStope): Promise<void> {
    this.stopeMesta.set(mestoId, kopija(s));
  }

  async lanac(id: string): Promise<AvansniLanac | undefined> {
    const l = this.lanci.get(id);
    return l && kopija(l);
  }

  async lanacPorudzbine(porudzbina: string): Promise<AvansniLanac | undefined> {
    for (const l of this.lanci.values()) if (l.porudzbina === porudzbina) return kopija(l);
    return undefined;
  }

  async sacuvajLanac(l: AvansniLanac): Promise<void> {
    this.lanci.set(l.id, kopija(l));
  }

  async obrisiLanac(id: string): Promise<void> {
    this.lanci.delete(id);
  }

  async sviLanci(): Promise<AvansniLanac[]> {
    return [...this.lanci.values()].map(kopija);
  }
}
