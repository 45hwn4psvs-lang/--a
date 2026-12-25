/** Webhook adresa organizacije i referenca na tajnu potpisa (tabela `webhook_endpoints`). */
export interface CiljIsporuke {
  url: string;
  tajnaRef: string;
}

export interface DogadjajZaIsporuku {
  id: string;
  organizationId: string;
  kljuc: string;
  vrsta: string;
  payload: unknown;
  pokusaj: number;
  nastalo: Date;
  /** Iz iste organizacije i iste transakcije kao i događaj; nema ga ako organizacija nema adresu. */
  cilj?: CiljIsporuke;
}

/** Kuda worker isporučuje događaje iz tabele outbox. Uspeh je povratak bez greške. */
export interface OutboxSink {
  /** Bez adrese se ne preuzima: događaji čekaju (ne označavaju se kao isporučeni). */
  readonly zahtevaCilj?: boolean;
  dostavi(d: DogadjajZaIsporuku): Promise<void>;
  zatvori?(): void;
}
