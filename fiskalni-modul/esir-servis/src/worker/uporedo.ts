/** Ograničenja uporednog rada worker-a (ESIR_WORKER_*). */
export interface PodesavanjeWorkera {
  /** Organizacija koje istovremeno rade nad bazom (ona koja čeka PFR ne zauzima mesto). */
  organizacija: number;
  /** Poslova (prodaja) istovremeno: ukupno, po organizaciji i po adresi PFR-a. */
  ukupno: number;
  poOrganizaciji: number;
  poAdresi: number;
}

export interface PosaoNaAdresi {
  /** Host PFR-a. */
  adresa: string;
  posao: () => Promise<void>;
}

interface Stavka {
  adresa: string;
  pokreni: () => void;
  odbaci: () => void;
}

const uvecaj = (m: Map<string, number>, k: string, za: number): void => {
  const n = (m.get(k) ?? 0) + za;
  if (n <= 0) m.delete(k);
  else m.set(k, n);
};

/**
 * Raspored poslova worker-a: organizacije idu kružno, pa zaostatak jedne ne odlaže posao druge. Posao čeka na red pre
 * nego što išta pročita ili upiše; posle gašenja se nezapočeti samo odbace (ništa nisu upisali).
 */
export class Rasporedjivac {
  private ukupno = 0;
  private readonly poOrg = new Map<string, number>();
  private readonly poAdresi = new Map<string, number>();
  /** Redosled unosa = red organizacija za sledeći posao. */
  private readonly redovi = new Map<string, Stavka[]>();
  private zaustavljen = false;

  constructor(private readonly p: PodesavanjeWorkera) {}

  /** Vraća se kad su svi poslovi gotovi; prva greška se prosleđuje tek tada. */
  async izvrsi(org: string, poslovi: readonly PosaoNaAdresi[]): Promise<void> {
    if (this.zaustavljen) return;
    const red = this.redovi.get(org) ?? [];
    this.redovi.set(org, red);
    const gotovi = poslovi.map(
      ({ adresa, posao }) =>
        new Promise<void>((resi, odbij) => {
          red.push({
            adresa,
            odbaci: resi,
            pokreni: () => {
              this.zauzmi(org, adresa, 1);
              void posao()
                .then(resi, odbij)
                .finally(() => {
                  this.zauzmi(org, adresa, -1);
                  this.pokreniSledece();
                });
            },
          });
        }),
    );
    this.pokreniSledece();
    const ishodi = await Promise.allSettled(gotovi);
    const greska = ishodi.find((x): x is PromiseRejectedResult => x.status === 'rejected');
    if (greska) throw greska.reason;
  }

  zaustavi(): void {
    this.zaustavljen = true;
    for (const red of this.redovi.values()) for (const s of red) s.odbaci();
    this.redovi.clear();
  }

  private zauzmi(org: string, adresa: string, za: number): void {
    this.ukupno += za;
    uvecaj(this.poOrg, org, za);
    uvecaj(this.poAdresi, adresa, za);
  }

  private pokreniSledece(): void {
    let pokrenuto = true;
    while (pokrenuto && this.ukupno < this.p.ukupno) {
      pokrenuto = false;
      for (const [org, red] of this.redovi) {
        if (red.length === 0) {
          this.redovi.delete(org);
          continue;
        }
        if ((this.poOrg.get(org) ?? 0) >= this.p.poOrganizaciji) continue;
        const i = red.findIndex((s) => (this.poAdresi.get(s.adresa) ?? 0) < this.p.poAdresi);
        if (i < 0) continue;
        const [stavka] = red.splice(i, 1);
        this.redovi.delete(org);
        if (red.length > 0) this.redovi.set(org, red);
        stavka!.pokreni();
        pokrenuto = true;
        break;
      }
    }
  }
}

/** Brojač mesta sa redom čekanja (FIFO). */
export class Mesta {
  private readonly red: (() => void)[] = [];

  constructor(private slobodno: number) {}

  uzmi(): Promise<void> {
    if (this.slobodno > 0) {
      this.slobodno--;
      return Promise.resolve();
    }
    return new Promise((r) => this.red.push(r));
  }

  pusti(): void {
    const sledeci = this.red.shift();
    if (sledeci) sledeci();
    else this.slobodno++;
  }
}
