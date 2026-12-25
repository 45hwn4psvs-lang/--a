/** Tajne fiskalnog mesta. E-most čuva šifrovano ([KMS/Vault]); jezgro ih nikad ne loguje ni upisuje. */
export interface TajneMesta {
  /** Vlasnik tajne; ako je zadat, mora da se poklopi sa organizacijom mesta. */
  organizationId?: string;
  pfx: Uint8Array;
  lozinka: string;
  pak: string;
}

export interface SecretStore {
  procitaj(ref: string): Promise<TajneMesta>;
}
