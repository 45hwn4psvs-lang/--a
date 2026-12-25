# Katalog uzoraka za razred Napredni

- **Izvor:** R-031, R-036, R-037, R-146–R-149 (`requirements-raw.md`).
- **Kako se uzorci izdaju:** na sandbox-u, kroz naš program (sa ESIR brojem), a ne ručno kroz curl.
- **Šta se predaje:** slike računa (.png) sa PFR brojem. Broj mora postojati u TaxCore bazi.
- **Status:** `—` čeka, `✓` izdat (uz PFR broj i datum).

## Obavezni uzorci

| # | Vrsta | ID kupca | Posebni uslovi | PFR broj | Status |
|---|---|---|---|---|---|
| U-01 | PP Promet Prodaja | da | Opciono polje kupca (samo na PP) | | — |
| U-02 | PP Promet Prodaja | ne | 5 artikala, 5 različitih oznaka; cene sa decimalama (test zaokruživanja); 1 artikal sa GTIN-om; više načina plaćanja; kusur | | — |
| U-03 | PR Promet Refundacija | da | Referenca na U-01 | | — |
| U-04 | KP Kopija Prodaja | da | Referenca na PP; „ОВО НИЈЕ ФИСКАЛНИ РАЧУН“ | | — |
| U-05 | KP Kopija Prodaja | ne | | | — |
| U-06 | KR Kopija Refundacija | da | **Referenca na PR, ne na kopiju**; linija za potpis kupca | | — |
| U-07 | RP Predračun Prodaja | da | | | — |
| U-08 | RP Predračun Prodaja | ne | | | — |
| U-09 | RR Predračun Refundacija | da | | | — |
| U-10 | OP Obuka Prodaja | da | | | — |
| U-11 | OP Obuka Prodaja | ne | | | ✓ sandbox, bez ESIR broja, samo test veze (E-03) |
| U-12 | OR Obuka Refundacija | da | | | — |
| U-13 | AP Avans Prodaja | da | Polje za reklamu | | — |
| U-14 | AP Avans Prodaja | ne | | | — |
| U-15 | AP Avans Prodaja | da/ne | **ESIR vreme** bar 1 dan pre PFR vremena (virman; smer UNVERIFIED, Q-07) | | — |
| U-16 | AR Avans Refundacija | da | Referenca na poslednji AP u lancu | | — |
| U-17 | PP Promet Prodaja | da | **Zatvara avans**: lanac AP → AR → PP | | — |
| U-18 | PP preko **L-PFR-a** | — | **Ne traži se:** prvo odobrenje je samo za internet prodavnicu (ADR (c)) | | N/P |

## Provera pre predaje (česte greške, R-149)

- Opciono polje kupca samo na PP.
- Uzorak „sa ID kupca“ ima polje ID kupca, a uzorak „bez“ ga nema.
- ESIR broj = IB/verzija iz prijave.
- „ОВО НИЈЕ ФИСКАЛНИ РАЧУН“ dvostruko većim fontom na kopiji, predračunu i obuci.
- KR ima liniju za potpis i referencu na PR.
- QR se skenira.
- ID kupca i opciono polje su iz šifarnika.

## Mejlovi u postupku

- `mejlovi/01-pu-pitanja.md`: pitanja pre predaje. Nacrt je u Gmail-u, nije poslat.
- Mejl „tehnički deo dostavljen“ priprema se kad svi uzorci budu `✓`.
