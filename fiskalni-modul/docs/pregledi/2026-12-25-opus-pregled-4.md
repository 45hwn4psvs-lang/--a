# Opus pregled 4 (2026-12-25): 36699dd i dba888a

Samo čitanje. Testovi: jezgro 234/234, esir-servis 192/192 nad PG16. Repro: `scratchpad/repro4/`.
Tvrdnje 1–10, E1–E10 i Ostalo iz pregleda 3 zatvorene, osim nalaza ispod. Porez po oznaci (dba888a) ispravan; API, „ПДВ на аванс“ i lanac uzimaju iznose iz PFR `taxItems`.

## Nalazi
1. **Prodaja trajno blokirana uz `sale_pending_check`** kad GET ranijeg pokušaja trajno ne odgovara (npr. istekao stari sertifikat); `odbaci` odbija NEJASNO; 7 dana bez alarma. CONFIRMED.
2. **Konačni račun kad avans pokriva 100 %**: plaćanje 0,00 nije provereno na sandbox-u; AR ide pre PP. PLAUSIBLE.
3. **`proveriBrojac` ne skalira** (nema indeksa na `issued_at`, učitava pune payload-e). CONFIRMED.
4. **Advisory lock na posebnoj konekciji može tiho da se izgubi**; nema `lock_timeout`. CONFIRMED u kodu, redak.
5. **Lažne rupe u `totalCounter`** kad isti sertifikat koristi neko van servisa; dvostruki alarm. PLAUSIBLE.
6. `porezIzBruto` zastareo (daje 4,95 umesto 4,96); half-up vs half-even na 2. decimali nije dokazano. LOW.
7. Nazivi avansa za uvezen lanac zakucavaju 20/10 %. LOW.
8. Tekst uzoraka: „Последњи авансни рачун“ i iznosi u reklami kao u primeru PU. LOW.

## Presuda
- (a) 17 uzoraka na sandbox-u sa pravim IB: **DA**, uz uslove: novo pokretanje, ESIR_VERZIJA = verzija iz prijave, bez paralelnih računa istim sertifikatom, poželjno nalaz 8 pre toga.
- (b) Produkcija: blokiraju 1, 2, 3; zatim 4. Otvoreno: pravni stav za šifre avansa 12/13 i pravilo poreza za 20 %.
