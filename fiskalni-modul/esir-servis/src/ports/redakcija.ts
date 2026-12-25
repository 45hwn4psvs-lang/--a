/** Redakcija tajni u svemu što ide u log, poruku greške ili izveštaj o padu. */
export const UKLONJENO = '[uklonjeno]';

/** Vrednosti tajni viđene u ovom procesu (PAC, lozinka .pfx); samo u memoriji. */
const poznate = new Set<string>();

export function zapamtiTajnu(vrednost: string): void {
  if (vrednost.length >= 4) poznate.add(vrednost);
}

const OBRASCI: [RegExp, string][] = [
  [/\bBearer\s+[\w.~+/=-]+/gi, `Bearer ${UKLONJENO}`],
  [/\b(?:test|live)_[A-Za-z0-9_-]{32,}/g, UKLONJENO],
  [/(\b(?:PAC|passphrase|password|lozinka)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, `$1${UKLONJENO}`],
  [/(\bPAK\b["']?\s*=\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi, `$1${UKLONJENO}`],
  [/(\b(?:postgres(?:ql)?|https?):\/\/[^\s/:@]+:)[^\s/@]+@/gi, `$1${UKLONJENO}@`],
];

export function ocistiTekst(tekst: string): string {
  let t = tekst;
  for (const v of poznate) t = t.replaceAll(v, UKLONJENO);
  for (const [obrazac, zamena] of OBRASCI) t = t.replace(obrazac, zamena);
  return t;
}

/** Neuhvaćene greške: Node bi ispisao ceo objekat greške (sa svojim poljima), a ovde ide samo očišćen tekst. */
export function zastitiProces(pisac: (red: string) => void = (r) => process.stderr.write(r + '\n')): void {
  const padni = (e: unknown): void => {
    const opis = e instanceof Error ? (e.stack ?? `${e.name}: ${e.message}`) : String(e);
    pisac(JSON.stringify({ t: new Date().toISOString(), nivo: 'error', poruka: 'proces pada', detalj: ocistiTekst(opis).slice(0, 2000) }));
    process.exit(1);
  };
  process.on('uncaughtException', padni);
  process.on('unhandledRejection', padni);
}
