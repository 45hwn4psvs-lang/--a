import type { CertificateReader, PodaciSertifikata } from '../portovi/sertifikat.js';

/** Vraća zadate podatke, bez čitanja bajtova. */
export class LazniCitacSertifikata implements CertificateReader {
  constructor(private readonly podaci: PodaciSertifikata) {}
  async procitaj(_pfx: Uint8Array, _lozinka: string): Promise<PodaciSertifikata> {
    return { ...this.podaci };
  }
}
