export type Polja = Record<string, string | number | boolean | undefined>;

/** Struktuiran log. Nikad tajne, nikad tela zahteva sa ličnim podacima. */
export interface Logger {
  info(poruka: string, polja?: Polja): void;
  warn(poruka: string, polja?: Polja): void;
  error(poruka: string, polja?: Polja): void;
}
