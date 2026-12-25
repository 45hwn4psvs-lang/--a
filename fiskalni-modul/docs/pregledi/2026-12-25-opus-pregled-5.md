# Opus pregled 5 (2026-12-25): eb55729..6adb6ea

Testovi: jezgro 239/239, esir-servis 197/197 (sveža PG, 0001–0013). Repro: `scratchpad/r5/`.

## Nalazi
1. **HIGH: reject posle 24 h može da napravi drugi račun za istu prodaju** (pokušaj sa nepoznatim ishodom; jedan NEJASNO dovoljan). Isto važi odmah posle mirovanja za 401/403 i promenu identiteta. CONFIRMED.
2. **HIGH (operativno): 0013 blokira zamenu sertifikata ≥7 dana**, a rok se pomera sa svakom izmenom. CONFIRMED.
3. MEDIUM: `sale_blocked_needs_operator` i za prolazne smetnje (jedan 503, spor GET). CONFIRMED.
4. MEDIUM: gap detekcija grupiše po `signedBy`, a brojač ide po `requestedBy` → lažne rupe kod ≥2 prodajna mesta. CONFIRMED (unit).
5. MEDIUM-LOW: `BRAVA_IZGUBLJENA` samo prijavljuje; posao je već commit-ovan. CONFIRMED mehanizam.
6. LOW: iscrpljivanje pool-a za brave; jedan budžet od 20 s za sve generacije. PLAUSIBLE.
7. LOW: 0013 bez CONCURRENTLY; `search_path` bez `pg_temp`. RLS netaknut.
8. LOW: naziv avansa: prvi PIM ključ pobeđuje; tenant van PDV-a dobija „10“ umesto „13“.

## Presuda
- (a) Sandbox, 17 uzoraka sa pravim IB: **DA**, uz uslove: novo pokretanje, ESIR_VERZIJA iz prijave, sertifikat samo za servis, ništa van servisa tokom serije, RECONCILING samo čekati, nikad reject.
- (b) Produkcija: blokiraju 1 i 2; pre puštanja i 3 i 4.
