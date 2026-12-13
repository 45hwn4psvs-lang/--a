/** Čita podatke sa .p12/.pfx. E-most implementira (OID 1.3.6.1.4.1.49952.X.Y.7 za V-PFR URL). */
export interface PodaciSertifikata {
  jid: string;
  ime: string;
  vaziDo: Date;
  vpfrUrl?: string;
}

export interface CertificateReader {
  procitaj(pfx: Uint8Array, lozinka: string): Promise<PodaciSertifikata>;
}
