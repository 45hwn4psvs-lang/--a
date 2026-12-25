# Opus pregled 6 (2026-12-25): d2835c8..2571056

Testovi: jezgro 256/256, esir-servis 202/202 (PG16, 0001–0015). Repro: `scratchpad/r6/`. Nalazi 2–8 iz pregleda 5 stoje.

## Nalazi
1. **HIGH: accept sa portala veže broj koji PFR ne potvrđuje** (dozvoljen i na jasan NE_POSTOJI/TUDJI; iznos se ne proverava; takav zapis ne ide u naknadnu proveru). Može lažno „fiskalizovati“ prodaju ili napraviti drugi račun. CONFIRMED.
2. **HIGH: reject sa `not_at_tax_authority` bez praga od 24 h; nova generacija posle odluke ne radi GET** → drugi račun. CONFIRMED (mehanizam).
3. **MEDIUM-HIGH: račun sa portala je `issued` bez žurnala i QR-a, bez oznake.** CONFIRMED.
4. MEDIUM: `potreban_storno` i kad je to jedini račun prodaje → rizik da se stornira jedini račun. CONFIRMED.
5. LOW: naknadna provera posle potvrde „ne postoji“ se nikad ne zatvara. CONFIRMED.
6. LOW: 401/403 nedosledno (POST 403 bez mirovanja; jedan GET 403 odmah blokira). CONFIRMED.

## Presuda
- (a) Sandbox, 17 uzoraka: **DA**, uz uslove iz pregleda 5 i: nikakav accept ni reject; RECONCILING samo čekati; stati na prvi `rupa_u_brojacu`, `duplikat_kod_pu` ili `prodaja_blokirana`.
- (b) Produkcija: blokiraju 1, 2, 3; pre puštanja i 4.

## Odluka koordinatora (2026-12-25)
Operaterske radnje koje ručno razrešavaju nepoznat ishod (accept brojem sa portala, reject „ne postoji kod PU“) uklanjaju se iz verzije 1.0.0. Takav zapis razrešava samo GET po RequestId kod PFR-a. Ako GET trajno ne radi, ide alarm i ručni postupak po runbook-u, van API-ja. Razlog: tri kruga pregleda su pokazala da svaka ručna prečica otvara put do dva računa ili lažno izdatog računa.
