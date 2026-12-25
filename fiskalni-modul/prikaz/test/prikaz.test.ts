import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  html, izaberiQr, otvoriPregledac, pripremi, prikazi, SIRINA_TACKE, tackeUMm, ucitaj,
  type Format, type Pregledac,
} from '../src/index.js';
import { citajQr, imaAlat, nijeFiskalni, odgovor, pdfStrana, pdfTekst, SLUCAJEVI, url } from './pomoc.js';

let pregledac: Pregledac;
beforeAll(async () => {
  pregledac = await otvoriPregledac();
});
afterAll(async () => {
  await pregledac.close();
});

const FORMATI: Format[] = ['a4', '58', '80'];
const sirina = (f: Format): number => (f === 'a4' ? 794 : SIRINA_TACKE[f]);

interface Mera {
  zurnal: string;
  prelomljeni: string[];
  sirinaStrane: number;
  osnovni: number;
  poruke: number[];
  redosled: string[];
  linkovi: string[];
  qr: number;
}

async function izmeri(sadrzaj: string, f: Format): Promise<Mera> {
  const s = await ucitaj(pregledac, sadrzaj, sirina(f));
  const mera = await s.evaluate<Mera>(`(() => {
    const sve = (q) => [...document.querySelectorAll(q)];
    const px = (e, p) => parseFloat(getComputedStyle(e)[p]);
    const racun = document.querySelector('.racun');
    return {
      zurnal: sve('.j').map((e) => e.textContent).join(''),
      prelomljeni: sve('.j:not(.nf)').filter((e) => e.offsetHeight > px(racun, 'lineHeight') * 1.5).map((e) => e.textContent),
      sirinaStrane: document.documentElement.scrollWidth,
      osnovni: px(racun, 'fontSize'),
      poruke: sve('.poruka').map((e) => px(e, 'fontSize')),
      redosled: sve('.j, .qr, .provera, .potpis, .reklama').map((e) => e.getAttribute('class').split(' ')[0]),
      linkovi: sve('a').map((a) => a.getAttribute('href')),
      qr: sve('svg.qr').length,
    };
  })()`);
  await s.close();
  return mera;
}

describe('žurnal se prikazuje doslovno', () => {
  for (const { vrsta, oznaka, naslov } of SLUCAJEVI) {
    it(`${vrsta} ${oznaka}: tekst iz HTML-a jednak je ulazu, bez preloma redova`, async () => {
      const o = odgovor(oznaka, naslov, nijeFiskalni(vrsta));
      for (const f of FORMATI) {
        const m = await izmeri(html(pripremi(o), f), f);
        expect(m.zurnal).toBe(o.journal);
        expect(m.prelomljeni).toEqual([]);
        expect(m.sirinaStrane).toBe(sirina(f));
      }
    });
  }

  it.skipIf(!imaAlat('pdftotext'))('PDF sadrži sve redove žurnala, istim redom', async () => {
    const o = odgovor();
    const p = await prikazi(o, {}, { pregledac });
    const zbij = (s: string): string => s.replace(/\s+/g, '');
    const izPdfa = zbij(pdfTekst(p.pdf));
    let od = 0;
    for (const red of o.journal.split('\r\n').map(zbij).filter(Boolean)) {
      const gde = izPdfa.indexOf(red, od);
      expect(gde, red).toBeGreaterThanOrEqual(0);
      od = gde + red.length;
    }
  });
});

describe('QR kod', () => {
  it('PNG 58 i 80 mm: dekodira se u verificationUrl, 40–50 mm na 203 dpi', async () => {
    const o = odgovor();
    const p = await prikazi(o, {}, { pregledac });
    for (const [png, w] of [[p.png58, 384], [p.png80, 576]] as const) {
      expect(png.readUInt32BE(16)).toBe(w);
      const qr = citajQr(png);
      expect(qr.data).toBe(o.verificationUrl);
      for (const mm of qr.mm) {
        expect(mm).toBeGreaterThanOrEqual(39.9); // jsQR procenjuje uglove; tačna mera je ispod
        expect(mm).toBeLessThanOrEqual(50);
      }
    }
  });

  it('izabrana veličina je 40–50 mm i staje na papir, za razne dužine URL-a', () => {
    for (let duzina = 100; duzina <= 1200; duzina += 25) {
      for (const w of Object.values(SIRINA_TACKE)) {
        const q = izaberiQr(url(duzina), w);
        expect(tackeUMm(q.tacke)).toBeGreaterThanOrEqual(40);
        expect(tackeUMm(q.tacke)).toBeLessThanOrEqual(50);
        expect(q.tacke).toBeLessThanOrEqual(w);
      }
    }
  });

  it.skipIf(!imaAlat('pdftoppm'))('PDF A4: dekodira se i meri 40–50 mm', async () => {
    const o = odgovor();
    const p = await prikazi(o, {}, { pregledac });
    const qr = citajQr(pdfStrana(p.pdf));
    expect(qr.data).toBe(o.verificationUrl);
    for (const mm of qr.mm) {
      expect(mm).toBeGreaterThanOrEqual(40);
      expect(mm).toBeLessThanOrEqual(50);
    }
  });
});

describe('vrste računa', () => {
  for (const { vrsta, transakcija, oznaka, naslov } of SLUCAJEVI) {
    it(`${vrsta}/${transakcija}: poruka, potpis i mesto QR koda`, async () => {
      const o = odgovor(oznaka, naslov, nijeFiskalni(vrsta));
      const r = pripremi(o);
      expect([r.vrsta, r.transakcija]).toEqual([vrsta, transakcija]);
      for (const f of FORMATI) {
        const m = await izmeri(html(r, f), f);
        expect(m.poruke).toHaveLength(nijeFiskalni(vrsta) ? 3 : 0);
        for (const v of m.poruke) expect(v).toBeGreaterThanOrEqual(2 * m.osnovni);
        const potpis = vrsta === 'Copy' && transakcija === 'Refund';
        expect(m.redosled.includes('potpis')).toBe(potpis);
        // QR je pre završne linije (R-063).
        expect(m.redosled.filter((k) => k !== 'potpis').slice(-2)).toEqual(['qr', 'j']);
      }
    });
  }

  it('reklama je ispod završne linije; avans bez nje daje upozorenje', async () => {
    const o = odgovor('АП', 'АВАНС ПРОДАЈА');
    const r = pripremi(o, { reklama: 'Хвала <на> поверењу' });
    const m = await izmeri(html(r, '80'), '80');
    expect(m.redosled.slice(-2)).toEqual(['j', 'reklama']);
    expect(m.zurnal).toBe(o.journal);
    expect(r.upozorenja).toEqual([]);
    expect(pripremi(o).upozorenja.join()).toContain('R-069');
  });

  it('potpis se može izostaviti (bezgotovinski povraćaj)', () => {
    const o = odgovor('КР', 'КОПИЈА РЕФУНДАЦИЈА', true);
    expect(html(pripremi(o), '58')).toContain('Потпис купца:');
    expect(html(pripremi(o, { potpisKupca: false }), '58')).not.toContain('Потпис купца:');
  });

  it('odbija vrstu koja se ne slaže sa PFR brojačem i kopiju bez poruke', () => {
    expect(() => pripremi(odgovor(), { invoiceType: 'Copy' })).toThrow(/PFR brojač/);
    expect(() => pripremi(odgovor('КП', 'КОПИЈА ПРОДАЈА', false))).toThrow(/НИЈЕ ФИСКАЛНИ/);
  });
});

describe('elektronski račun', () => {
  it('umesto QR koda ima klikabilan link, i u HTML-u i u PDF-u', async () => {
    const o = odgovor();
    const p = await prikazi(o, { dostava: 'electronic' }, { pregledac });
    const m = await izmeri(p.html, 'a4');
    expect(m.qr).toBe(0);
    expect(m.linkovi).toEqual([o.verificationUrl]);
    expect(m.zurnal).toBe(o.journal);
    expect(p.pdf.toString('latin1')).toContain(o.verificationUrl);
  });
});
