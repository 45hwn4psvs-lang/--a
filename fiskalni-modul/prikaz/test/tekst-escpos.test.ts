import { describe, expect, it } from 'vitest';
import { escpos, matrica, pripremi, qrZaPapir, tackeUMm, tekst, type Papir } from '../src/index.js';
import { citajQr, dekodiraj, nijeFiskalni, odgovor, SLUCAJEVI, url } from './pomoc.js';
import { PNG } from 'pngjs';

const PAPIRI: Papir[] = ['58', '80'];
const redovi = (journal: string): string[] => journal.split('\r\n').slice(0, -1);

describe('TXT', () => {
  for (const { vrsta, transakcija, oznaka, naslov } of SLUCAJEVI) {
    it(`${vrsta}/${transakcija}: redovi žurnala doslovno, dodaci van njih`, () => {
      const o = odgovor(oznaka, naslov, nijeFiskalni(vrsta));
      const t = tekst(pripremi(o, vrsta === 'Advance' ? { reklama: 'Ред 1\nРед 2' } : {}));
      const bezUrl = t.replace(`${o.verificationUrl}\r\n`, '');
      expect(bezUrl.startsWith(o.journal)).toBe(true);
      const dodatak = bezUrl.slice(o.journal.length);
      if (vrsta === 'Advance') expect(dodatak).toBe('\r\nРед 1\r\nРед 2\r\n');
      else if (vrsta === 'Copy' && transakcija === 'Refund') expect(dodatak).toContain('Потпис купца:');
      else expect(dodatak).toBe('');
      // URL je red ispred završne linije.
      expect(t.split('\r\n').indexOf(o.verificationUrl)).toBe(redovi(o.journal).length - 1);
    });
  }
});

describe('ESC/POS', () => {
  for (const papir of PAPIRI) {
    for (const { vrsta, oznaka, naslov } of SLUCAJEVI) {
      it(`${papir} mm ${oznaka}: tok se vraća u isti tekst, ništa ne prelazi širinu`, () => {
        const o = odgovor(oznaka, naslov, nijeFiskalni(vrsta));
        const d = dekodiraj(escpos(pripremi(o, { potpisKupca: false }), papir));
        expect(d.tekst).toBe(redovi(o.journal).join('\n') + '\n');
        expect(d.dupli).toBe(nijeFiskalni(vrsta) ? 'ОВО НИЈЕ ФИСКАЛНИ РАЧУН'.repeat(3) : '');
        // 58 mm: font B (42 kolone), jer žurnal ima 40 znakova; 80 mm: font A (48).
        expect(d.font).toBe(papir === '58' ? 1 : 0);
        expect(Math.max(...d.sirine)).toBeLessThanOrEqual(papir === '58' ? 42 : 48);
      });
    }

    it(`${papir} mm: QR nosi verificationUrl i meri 40–50 mm`, () => {
      const o = odgovor();
      const d = dekodiraj(escpos(pripremi(o), papir));
      expect(d.qr?.podaci).toBe(o.verificationUrl);
      const q = qrZaPapir(o.verificationUrl, papir);
      expect(d.qr?.modul).toBe(q.modul);
      const mm = tackeUMm(matrica(o.verificationUrl, q.nivo).moduli * q.modul);
      expect(mm).toBeGreaterThanOrEqual(40);
      expect(mm).toBeLessThanOrEqual(50);
    });
  }

  it('32 kolone (font A na 58 mm): prelom ne menja tekst', () => {
    const o = odgovor('ОП', 'ОБУКА ПРОДАЈА', true);
    const d = dekodiraj(escpos(pripremi(o), '58', { font: 'A' }));
    expect(d.tekst).toBe(redovi(o.journal).join('\n') + '\n');
    expect(Math.max(...d.sirine)).toBeLessThanOrEqual(32);
  });

  it('dodaci i kodne strane: latinična reklama prelazi na CP1250', () => {
    const o = odgovor('КР', 'КОПИЈА РЕФУНДАЦИЈА', true);
    const d = dekodiraj(escpos(pripremi(o, { reklama: 'Čekamo vas, Ђорђе' }), '80'));
    expect(d.tekst).toContain('Потпис купца:');
    expect(d.tekst.endsWith('\nČekamo vas, Ђорђе\n')).toBe(true);
    expect(d.strane).toEqual([46, 45, 46]);
  });

  it('CP866 nema Ј Љ Њ Ћ Џ Ђ pa za njih prelazi na CP1251; nepoznat znak je greška', () => {
    const o = odgovor();
    const d = dekodiraj(escpos(pripremi(o), '80', { kodnaStrana: 'cp866' }));
    expect(d.tekst).toBe(redovi(o.journal).join('\n') + '\n');
    expect(d.strane).toContain(46);
    expect(() => escpos(pripremi(o, { reklama: 'x \u001b y' }), '80')).toThrow(/U\+001B/);
    expect(() => escpos(pripremi(o, { reklama: '漢' }), '80')).toThrow(/U\+6F22/);
  });

  it('kad nema cele veličine modula, QR ide kao slika i dekodira se', () => {
    const duzina = 1680;
    expect(qrZaPapir(url(duzina), '58').ceoModul).toBe(false);
    const o = odgovor('ПП', 'ПРОМЕТ ПРОДАЈА', false, duzina);
    const { raster } = dekodiraj(escpos(pripremi(o), '58'));
    const tiha = 40;
    const png = new PNG({ width: raster!.sirina + 2 * tiha, height: raster!.visina + 2 * tiha });
    png.data.fill(255);
    for (let y = 0; y < raster!.visina; y++) {
      for (let x = 0; x < raster!.sirina; x++) {
        if (!(raster!.bitovi[y * (raster!.sirina / 8) + (x >> 3)]! & (0x80 >> (x & 7)))) continue;
        const i = ((y + tiha) * png.width + x + tiha) * 4;
        png.data.fill(0, i, i + 3);
      }
    }
    expect(citajQr(PNG.sync.write(png)).data).toBe(o.verificationUrl);
  });
});

describe('avans na konačnom računu', () => {
  it('tri reda avansa oko plaćanja, poravnata; redovi žurnala ostaju isti', () => {
    const o = odgovor();
    const t = tekst(pripremi(o, { avans: { placeno: '3500000.00', pdv: '356060.60', preostalo: '0.00' } }));
    const svi = t.split('\r\n');
    const i = svi.findIndex((r) => r.startsWith('Укупан износ:'));
    expect(svi[i + 1]).toMatch(/^Плаћено авансом: +3\.500\.000,00$/);
    expect(svi[i + 2]).toMatch(/^ПДВ на аванс: +356\.060,60$/);
    expect(svi[i + 3]).toMatch(/^Преостало за плаћање: +0,00$/);
    expect(svi[i + 4]!.startsWith('=')).toBe(true);
    for (const n of [1, 2, 3]) expect([...svi[i + n]!].length).toBe([...svi[i]!].length);
    const bez = [...svi.slice(0, i + 1), ...svi.slice(i + 4)].join('\r\n').replace(`${o.verificationUrl}\r\n`, '');
    expect(bez).toBe(o.journal);
  });
});
