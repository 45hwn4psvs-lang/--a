/**
 * Zapisi jezgra sadrže `Date`, a JSON ih gubi (postaju tekst). U bazi se zato datum čuva kao `{"$date": "<ISO>"}`
 * i pri čitanju se vraća u `Date`. Označeni oblik ne može da se pomeša sa običnim tekstom koji liči na datum.
 * Iznosi (pare) i količine su celi brojevi u sigurnom opsegu, pa prolaze kroz jsonb bez gubitka.
 */
const OZNAKA = '$date';

export function kodiraj(v: unknown): unknown {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new Error('neispravan datum u zapisu');
    return { [OZNAKA]: v.toISOString() };
  }
  if (Array.isArray(v)) return v.map(kodiraj);
  if (v !== null && typeof v === 'object') {
    const izlaz: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x !== undefined) izlaz[k] = kodiraj(x);
    }
    return izlaz;
  }
  if (typeof v === 'bigint') throw new Error('bigint se ne upisuje u jsonb zapis');
  return v;
}

export function dekodiraj<T>(v: unknown): T {
  return dekodirajVrednost(v) as T;
}

function dekodirajVrednost(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(dekodirajVrednost);
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const kljucevi = Object.keys(o);
    if (kljucevi.length === 1 && kljucevi[0] === OZNAKA && typeof o[OZNAKA] === 'string') {
      return new Date(o[OZNAKA]);
    }
    const izlaz: Record<string, unknown> = {};
    for (const k of kljucevi) izlaz[k] = dekodirajVrednost(o[k]);
    return izlaz;
  }
  return v;
}
