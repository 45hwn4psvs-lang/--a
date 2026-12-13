/** Tajne fiskalnog mesta. E-most čuva šifrovano ([KMS/Vault]); jezgro ih nikad ne loguje ni upisuje. */
export interface TajneMesta {
  pfx: Uint8Array;
  lozinka: string;
  pak: string;
}

export interface SecretStore {
  procitaj(ref: string): Promise<TajneMesta>;
}
