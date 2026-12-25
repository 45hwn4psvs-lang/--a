import { createHmac, timingSafeEqual } from 'node:crypto';

/** Zaglavlje potpisa webhook-a (ADR (f)): `t=<unix sekunde>,v1=<HMAC-SHA256 hex nad "t.telo">`. */
export const ZAGLAVLJE_POTPISA = 'Esir-Signature';
export const NAJVECE_ODSTUPANJE_S = 5 * 60;

const hmac = (tajna: string, t: number, telo: string): Buffer => createHmac('sha256', tajna).update(`${t}.${telo}`, 'utf8').digest();

/** Potpis se pravi pri svakom pokušaju isporuke, sa trenutnim vremenom. */
export function potpisiWebhook(tajna: string, telo: string, sad: Date): string {
  const t = Math.floor(sad.getTime() / 1000);
  return `t=${t},v1=${hmac(tajna, t, telo).toString('hex')}`;
}

/** Provera na strani primaoca: potpis mora da se poklopi, a vreme da odstupa najviše 5 minuta (u oba smera). */
export function proveriWebhook(tajna: string, telo: string, zaglavlje: string, sad: Date): boolean {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(zaglavlje);
  if (!m?.[1] || !m[2]) return false;
  const t = Number(m[1]);
  if (Math.abs(Math.floor(sad.getTime() / 1000) - t) > NAJVECE_ODSTUPANJE_S) return false;
  return timingSafeEqual(hmac(tajna, t, telo), Buffer.from(m[2], 'hex'));
}
