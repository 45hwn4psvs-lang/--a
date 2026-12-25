# Registar odobrenih elemenata EFU: pregled

Izvor: P1 u `sources.md`, sve stranice preuzete 2026-12-25. Navodimo samo nazive proizvoda, ne lične podatke podnosilaca.

## Brojke

- **1081 red**, poslednji redni broj 1082. Poslednje rešenje u registru je od 2. 12. 2026.
- Tipovi: ESIR 887, L-PFR 194.
- Vrsta odobrenja: Prenosivo (Napredni) 440, Prenosivo (Osnovni) 230, Neprenosivo 197, Prenosivo (bez razreda, L-PFR) 196, Prenosivo (Samo za automate) 18.
- Ukinuto odobrenje: 1.
- ESIR odobrenja po godini: 2021: 61, 2022: 534, 2023: 61, 2024: 47, 2025: 45, 2026: 139.
- Kolone: R. br., Tip EFU, Naziv EFU, Verzija, IB elementa EFU, Podnosilac/dobavljač, PIB i MB, Broj i datum rešenja o odobrenju, Broj i datum rešenja o ukidanju, Vrsta odobrenja.

## Zaključci za ADR

1. **Verzija je deo upisa.** Ista aplikacija ima više redova sa različitom verzijom, na primer MiniMax 1.0 (Osnovni, 2022) i 1.1 (Napredni, 2026), ili Teron ESIR 1.1 i 1.2. Po TAP pomoći (T7), „svaka nova verzija koja utiče na izgled fiskalnog računa zahteva novo odobrenje“. Šta se još računa kao povod za novo odobrenje: **UNVERIFIED**, ide u pitanja za PU.
2. **Javni fiskalni API kao ESIR je odobriv u razredu Napredni.** Primeri: FiskalAPI 1.0 (jul 2026), eFiskalizacija.cloud 1.2.0 (januar 2026), Otkucaj 1.3.5 (avgust 2026), Tezga – eKasa 1.1 (jul 2026), Fiscomm 1.0.0 (2022). Svi su „Prenosivo (Napredni)“.
3. **Prelazak sa Osnovni na Napredni ide kao nova verzija** (MiniMax 1.0 → 1.1). To je **UNVERIFIED** kao pravilo, a vidi se kao praksa.
4. **Neprenosivo** (197) znači rešenje za jednog obveznika, na primer hotelski softver. Za javni servis za više firmi treba **Prenosivo**.
5. **Isti dobavljač često odobrava i ESIR i L-PFR** (Teron, Otkucaj, FiskalAPI LPFR 1.0.0 iz decembra 2026). To se uklapa u naš plan da kasnije dodamo L-PFR.
6. Trajanje postupka se iz registra ne vidi, jer upisan je samo datum rešenja, ne datum podnošenja. Procenu od 2 do 6 nedelja treba proveriti kod PU.
