# Iznosi (u parama) kod kojih se half-up i half-even razlikuju u drugom koraku (round2 od round4 poreza po stavci).
from fractions import Fraction as F
def rhu(x):  # half away from zero za x >= 0
    q, r = divmod(x.numerator, x.denominator)
    return q + (1 if 2 * r >= x.denominator else 0)
stope = {'Ж 19%': 1900, 'A 10%': 1000, 'F 11%': 1100, 'E 6%': 600, 'Ђ 20% (prod)': 2000, 'Е 10% (prod)': 1000}
for ime, bp in stope.items():
    nadjeni = []
    for a in range(1, 300000):
        t4 = rhu(F(a * 100 * bp, 10000 + bp))  # jedinice 0,0001
        if t4 % 100 == 50 and (t4 // 100) % 2 == 0:
            nadjeni.append((a / 100, t4 / 10000))
            if len(nadjeni) == 3: break
    print(ime, nadjeni)
