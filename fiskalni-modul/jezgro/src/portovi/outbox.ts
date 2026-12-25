import type { Para } from '../domen/novac.js';
import type { Kolicina } from '../domen/kolicina.js';

export type VrstaDogadjaja = 'racun.fiskalizovan' | 'refundacija.izvrsena' | 'storno.izvrsen' | 'racun.greska';

/** Događaj za ostatak e-mosta (zalihe, pošta, Shopify). Ključ = PFR broj (ili zapis) + vrsta. */
export interface Dogadjaj {
  kljuc: string;
  organizationId?: string;
  vrsta: VrstaDogadjaja;
  zapisId: string;
  porudzbina: string;
  pfrBroj?: string;
  lokacija?: string;
  stavke: { naziv: string; sifra?: string; kolicina: Kolicina; ukupno: Para }[];
  razduziZalihe: boolean;
  /** Dokument ispravlja duplikat (ili je nad duplikatom): id zapisa čiji je duplikat višak. Nije nova prodaja ni povraćaj robe. */
  duplikatOd?: string;
}

export interface Outbox {
  /** Mora biti idempotentan po `kljuc` (trajno): oporavak objavljuje isti događaj ponovo. */
  objavi(d: Dogadjaj): Promise<void>;
}
