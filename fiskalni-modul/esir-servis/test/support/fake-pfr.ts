import { HttpGreska, type HttpOdgovor, type HttpPort, type HttpZahtev } from '@e-most/fiskalno-jezgro';

const STOPE: Record<string, number> = { 'Ђ': 20, 'Е': 10, 'А': 0 };

export const STATUS_PFR = {
  uid: 'AB12CD34',
  sdcDateTime: '2026-12-25T10:00:00+01:00',
  gsc: ['0000'],
  allTaxRates: [
    {
      validFrom: '2020-01-01T00:00:00+01:00',
      groupId: 6,
      taxCategories: [
        { name: 'ECAL', categoryType: 0, taxRates: [{ rate: 20, label: 'Ђ' }, { rate: 10, label: 'Е' }], orderId: 1 },
        { name: 'N-TAX', categoryType: 0, taxRates: [{ rate: 0, label: 'А' }], orderId: 2 },
      ],
    },
  ],
};

interface Racun {
  odgovor: Record<string, unknown>;
  telo: Record<string, unknown>;
}

/**
 * `nedostupan`: sve vraća 503 (na POST je to za jezgro nepoznat ishod); `preopterecen`: slanje računa vraća 429
 * (račun sigurno nije potpisan), status i provera rade.
 */
export type Ponasanje = 'ok' | 'nedostupan' | 'preopterecen' | 'istek_pre_slanja' | 'istek_posle_slanja_nije_stiglo' | 'istek_posle_slanja_stiglo';

/**
 * Lažni PFR bez mreže (HttpPort). Ponaša se kao V-PFR iz dokaza sa sandbox-a: isti RequestId ponovljen u POST-u pravi
 * NOV račun (E-06), a GET po nepoznatom RequestId vraća 200 sa telom `null` (E-05).
 */
export class FakePfr implements HttpPort {
  readonly zahtevi: HttpZahtev[] = [];
  readonly racuni = new Map<string, Racun[]>();
  ponasanje: Ponasanje = 'ok';
  /** Ponašanje samo za određene dokumente (npr. „konačni ne prolazi“). */
  ponasanjeZa: ((telo: { invoiceType: string; transactionType: string }) => Ponasanje | undefined) | undefined;
  kasnjenjeMs = 0;
  /** UID koji PFR upisuje kao `requestedBy` na računu (naš sertifikat; po njemu ide `totalCounter`). */
  uidNaRacunu = STATUS_PFR.uid;
  /** `signedBy`: kod V-PFR-a UID V-PFR-a, isti za sve tražioce. */
  uidPotpisnika = 'Dt1Ov2o0';
  private brojac = 0;

  get brojPostova(): number {
    return this.zahtevi.filter((z) => z.metod === 'POST').length;
  }

  get brojIzdatih(): number {
    return [...this.racuni.values()].reduce((s, l) => s + l.length, 0);
  }

  zahteviPoPutanji(metod: string, prefiks: string): HttpZahtev[] {
    return this.zahtevi.filter((z) => z.metod === metod && new URL(z.url).pathname.startsWith(prefiks));
  }

  private pare(v: unknown): number {
    return Math.round(Number(v) * 100);
  }

  private izdaj(z: HttpZahtev): Racun {
    const telo = JSON.parse(z.telo ?? '{}') as { items: { totalAmount: number; labels: string[] }[]; invoiceType: string; transactionType: string };
    const slovoVrste = ({ Normal: 'П', Training: 'О', Copy: 'К', Advance: 'А' } as Record<string, string>)[telo.invoiceType] ?? 'Р';
    const slovoTransakcije = telo.transactionType === 'Refund' ? 'Р' : 'П';
    let ukupno = 0;
    const poOznaci = new Map<string, number>();
    for (const s of telo.items) {
      const p = this.pare(s.totalAmount);
      ukupno += p;
      const oznaka = s.labels[0] ?? '';
      poOznaci.set(oznaka, (poOznaci.get(oznaka) ?? 0) + p);
    }
    this.brojac++;
    const n = this.brojac;
    const taxItems = [...poOznaci.entries()].map(([label, bruto]) => {
      const stopa = STOPE[label] ?? 0;
      return { categoryType: 0, label, amount: Math.round((bruto * stopa) / (100 + stopa)) / 100, rate: stopa, categoryName: 'ECAL' };
    });
    const odgovor = {
      requestedBy: this.uidNaRacunu,
      sdcDateTime: new Date().toISOString(),
      invoiceCounter: `${n}/${n}${slovoVrste}${slovoTransakcije}`,
      invoiceNumber: `FAKE0001-FAKE0001-${n}`,
      taxItems,
      verificationUrl: `https://suf.example.invalid/v/?vl=${n}`,
      journal: `==== ФИСКАЛНИ РАЧУН ====\r\n${telo.invoiceType} ${n}\r\n==== КРАЈ ====\r\n`,
      messages: 'Успешно',
      signedBy: this.uidPotpisnika,
      totalCounter: n,
      transactionTypeCounter: n,
      totalAmount: ukupno / 100,
    };
    return { odgovor, telo: telo as unknown as Record<string, unknown> };
  }

  async posalji(z: HttpZahtev): Promise<HttpOdgovor> {
    this.zahtevi.push(z);
    if (this.kasnjenjeMs > 0) await new Promise((r) => setTimeout(r, this.kasnjenjeMs));
    const putanja = new URL(z.url).pathname;
    const json = (status: number, t: unknown): HttpOdgovor => ({ status, zaglavlja: { 'content-type': 'application/json' }, telo: JSON.stringify(t) });

    if (putanja === '/api/v3/status') {
      if (this.ponasanje === 'nedostupan') return json(503, {});
      return json(200, STATUS_PFR);
    }
    if (z.metod === 'GET' && putanja.startsWith('/api/v3/invoices/')) {
      const id = decodeURIComponent(putanja.slice('/api/v3/invoices/'.length));
      const lista = this.racuni.get(id);
      const prvi = lista?.[0];
      return prvi ? json(200, prvi.odgovor) : { status: 200, zaglavlja: {}, telo: 'null' };
    }
    if (z.metod === 'POST' && putanja === '/api/v3/invoices') {
      const requestId = z.zaglavlja.RequestId ?? '';
      switch (this.ponasanjeZa?.(JSON.parse(z.telo ?? '{}')) ?? this.ponasanje) {
        case 'nedostupan':
          return json(503, {});
        case 'preopterecen':
          return json(429, {});
        case 'istek_pre_slanja':
          throw new HttpGreska('pre_slanja', 'mreza', 'veza nije uspostavljena');
        case 'istek_posle_slanja_nije_stiglo':
          throw new HttpGreska('posle_slanja', 'timeout', 'rok za odgovor je istekao');
        case 'istek_posle_slanja_stiglo': {
          const r = this.izdaj(z);
          this.racuni.set(requestId, [...(this.racuni.get(requestId) ?? []), r]);
          throw new HttpGreska('posle_slanja', 'timeout', 'rok za odgovor je istekao');
        }
        case 'ok': {
          const r = this.izdaj(z);
          this.racuni.set(requestId, [...(this.racuni.get(requestId) ?? []), r]);
          return json(200, r.odgovor);
        }
      }
    }
    return json(404, {});
  }
}
