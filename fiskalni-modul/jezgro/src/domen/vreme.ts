/** Vremenska zona prodavca. */
export const ZONA = 'Europe/Belgrade';

const FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: ZONA,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function delovi(d: Date): Record<string, string> {
  const r: Record<string, string> = {};
  for (const p of FORMAT.formatToParts(d)) r[p.type] = p.value;
  return r;
}

/** Pomak zone u minutima za dati trenutak (Beograd: 60 zimi, 120 leti). */
export function pomakMinuta(d: Date): number {
  const p = delovi(d);
  const lokalno = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    Number(p.hour), Number(p.minute), Number(p.second),
  );
  const bezMs = Math.floor(d.getTime() / 1000) * 1000;
  return Math.round((lokalno - bezMs) / 60000);
}

/** ISO 8601 u zoni Beograda sa eksplicitnim pomakom: 2026-12-12T14:32:07.000+01:00. */
export function isoBeograd(d: Date): string {
  const p = delovi(d);
  const pomak = pomakMinuta(d);
  const znak = pomak >= 0 ? '+' : '-';
  const a = Math.abs(pomak);
  const hh = String(Math.floor(a / 60)).padStart(2, '0');
  const mm = String(a % 60).padStart(2, '0');
  const ms = String(d.getUTCMilliseconds()).padStart(3, '0');
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${ms}${znak}${hh}:${mm}`;
}
