# Opus pregled 3 (2026-12-25): diff 61b5bb5..809e6f1

Pregledao Opus (max), samo čitanje. Repro: `scratchpad/repro3/test/repro3.test.ts` (R3-1..R3-7).
Dopuna za 809e6f1..HEAD je tražena i stiže posebno.

## Status ispravki iz pregleda 2
1 zatvoren · 2 većinom (nema detekcije po totalCounter) · 3 zatvoren · 4 zatvoren · 5 (a)(b) zatvoreni, (c) nije · 6 samo jezgro · 7 zatvoren za NADJEN · 8 zatvoren za live_.

## Nalazi (najteži prvo)
1. **Zamena u NOT_FISCALIZED se nikad ne pošalje, bez alarma** (`fiscal-service.ts:501-512`, `:1112`). Fix: RECONCILING `raniji_neproveren` + granica ponavljanja + alarm za stari NOT_FISCALIZED. CONFIRMED.
2. **Storno originala dok važi duplikat vraća robu na stanje** (`:1521`, `:1466`). Fix: odbiti storno/refundaciju originala dok postoji važeći duplikat. CONFIRMED.
3. **Promena sertifikata/URL/JID trajno blokira prodaju sa neproverenim pokušajem.** Fix: čuvati stari identitet; zabraniti zamenu dok ima nerazrešenih; `odbaci` za live_. CONFIRMED.
4. **Duplikat Refund/Advance nema put ispravke; refundacija duplikata liči na pravi povraćaj** (`:1414`, `:1497` vs `:447`, `:956`). CONFIRMED.
5. **Naknadna provera + nov ključ iste prodaje → dva primarna računa** (uzak prozor). Fix: `pg_advisory_xact_lock` po ključu prodaje. CONFIRMED uz ubačen redosled.
6. **409 `sale_already_recorded` meša trajno i prolazno.** Fix: `sale_pending_check` + Retry-After. CONFIRMED.
7. **Posle pune refundacije isti sadržaj pod novim ključem → nov račun.** Fix: tražiti `deo` ili `reissue`. CONFIRMED.
8. **`prihvati`/`odbaci`: revizija nije atomična, operater je slobodan tekst, nema live_ puta.** CONFIRMED.
9. **`order_ref` se ne normalizuje; Training/Normal različito u dve funkcije.** CONFIRMED.
10. **0007: RLS u redu, ali skup kandidata raste bez granice.** CONFIRMED.

## Presuda
- (a) Sandbox: bezbednost (nikad dva, nikad izgubljen) prihvatljiva uz uslove: poseban `order_ref` po uzorku; bez zamene sertifikata/JID/URL tokom serije; worker sa 0007; posle timeout-a ne raditi `cancel` sa novim ključem; pre predaje `/v1/status` čist, bez `duplikat_kod_pu`; ne stornirati original koji ima duplikat.
- (b) Produkcija: blokiraju nalazi 1–10, detekcija po totalCounter i serija kroz esir-servis nad PostgreSQL-om.
