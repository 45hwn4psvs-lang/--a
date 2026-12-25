import { createHash } from 'node:crypto';

/** JSON sa sortiranim ključevima, bez `undefined`: isto telo daje isti tekst bez obzira na redosled polja. */
export function kanonskiJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : kanonskiJson(x))).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return (
      '{' +
      Object.keys(o)
        .filter((k) => o[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + kanonskiJson(o[k]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(v);
}

export function hesTela(v: unknown): string {
  return createHash('sha256').update(kanonskiJson(v)).digest('hex');
}
