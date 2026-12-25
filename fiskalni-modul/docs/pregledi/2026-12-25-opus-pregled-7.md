# Opus pregled 7 (2026-12-25): 710c0ad..8d24195

Testovi: jezgro 268/268, esir-servis 210/210 (PG16, 0001–0018). Repro: `scratchpad/r7/`. Ispravke pregleda 6 (jezgro) su ispravne.

## Nalazi (webhook isporuka)
1. **Refund/storno event može stići pre sale event-a**; strogi primalac trajno staje, bez alarma i dead-letter-a. CONFIRMED.
2. **SKIP LOCKED + gate: kasniji event prolazi dok je raniji zaključan** (istek zakupa); zakup po satu workera. CONFIRMED mehanizam.
3. **`secret_ref` kolizija** (`acme-1` i `ACME_1` → ista tajna): event jednog tenanta potpisan tajnom drugog. CONFIRMED. Uz to: keš celog env fajla sa PFX lozinkama 5 s.
4. **Org bez webhook adrese ostaje u petlji workera zauvek** (regresija). CONFIRMED.
5. **SSRF**: adresa može biti privatna/metadata IP; DNS rebinding. CONFIRMED (samo admin upisuje).
6. **NOTIFY**: spoofing i neograničen rast mape. CONFIRMED.
7. Runbook: netačno „dva NE_POSTOJI → zatvara se“ (ispravljeno); sitnice u 0017 i mapiranju starih odluka. LOW.
8. `racun.greska` može da se izgubi (postojalo ranije). PLAUSIBLE.

## Presuda
- (a) Sandbox, 17 uzoraka: **DA**, uz uslove: bez webhook adrese za sandbox org, jedan worker, između originala i refundacije/storna sačekati jedan krug workera, plus uslovi iz ranijih pregleda.
- (b) Produkcija: blokiraju 1, 2 (pre više worker-a), 3, 4; pre puštanja i 5, 6, 8.
