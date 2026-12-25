# Opus pregled 2: ispravke jezgra 36874c9..e12e8f0 (2026-12-25)

**Presuda: da, automatski retry na sandbox-u je bezbedan, uz uslove na kraju. Za produkciju ne.** Glavni tok retry-a je ispravan. Rupe koje ostaju su retke ili nisu vezane za sam retry, ali dve od njih (nalazi 1 i 3) vode do dva računa ili do izgubljenog računa.

Pregledao sam diff `36874c9..e12e8f0` za jezgro. HEAD je `a2353b9`, ali jezgro se od `e12e8f0` nije menjalo. U repo-u nisam ništa menjao. Postojeći testovi prolaze, 175/175.

Repro testovi su u `(scratch)` (R1–R8) i `(scratch)` (R2c, R7b). Pokreću se sa `npx vitest run test/pregled2.test.ts test/pregled2b.test.ts` iz `(scratch)`. Prolaze jer proveravaju sadašnje, pogrešno ponašanje; dokaz ispisuju u konzolu.

Fajlovi: `fiscal-service.ts` i `ponavljanje.ts` su u `/home/user/--a/fiskalni-modul/jezgro/src/servis/`, a esir-servis fajlovi u `/home/user/--a/fiskalni-modul/esir-servis/`.

## Status tvrdnji
- **Zatvoreno u osnovnom scenariju: 1, 2, 3, 7, 8, 9, 12, 14.** To su: dva null-a razmaknuta za period mirovanja, GET pre svakog ponavljanja, CAS pri oporavku, RequestId po pokušaju, `zastoNijeNas`, `dovrsen` i `oporavi`.
- **Ostaju rupe:**
  - nalaz 4 (moji nalazi 1 i 8);
  - nalaz 6 (moj nalaz 4);
  - nalaz 7 (moji nalazi 2 i 5);
  - nalaz 3 (moj nalaz 3);
  - nalaz 9 (moj nalaz 6);
  - nalaz 8 (moj nalaz 7);
  - nalaz 14 (moj nalaz 5).

## Nalazi

**1. Ključ prodaje tiho vraća star (i storniran) račun za novu prodaju.** CONFIRMED (R2, R2b, R2c)
- **Gde:**
  - `fiscal-service.ts:378-382`: za `izdaj` nema `smeDalje`, pa svaki FISCALIZED nosilac vodi u `{ tudji: y }`.
  - `fiscal-service.ts:291-301`: `tudjiZapis` bez pravila `vrati` jednostavno vraća taj zapis.
  - `ponavljanje.ts:35-43`.
  - esir-servis `src/api/receipts.service.ts:217`: odgovor 200 sa `Idempotent-Replayed`.
- **Scenario:**
  - (a) Račun za ORD se stornira, pa se ispravljen račun šalje pod K2 sa istim `order_ref`. Vraća se stornirani original. Kod PU prodaja nema važeći račun, što krši „nikad ne izgubiti“.
  - (b) Druga, različita prodaja iste porudžbine bez `deo` (900 din) dobija prvi račun od 30.200 din.
  - (c) esir-servis `type=advance`: druga uplata od 5.000 vraća prvu od 10.000.
- **Fix:**
  - Kada nosilac i zahtev nemaju isti sadržaj (`!istiSadrzaj`), vratiti grešku `PRODAJA_ZAUZETA` (409) sa uputstvom za `deo`.
  - Potpuno refundiran ili storniran nosilac tretirati kao oslobođen (`generacija++`).
  - Za `izdaj` sa `vrsta: 'Advance'` primeniti ista pravila kao `uplata`.

**2. Kasno potpisan raniji pokušaj se ne otkriva kada je zapis već razrešen.** CONFIRMED u repro-u (R1); stvaran okidač PLAUSIBLE
- **Gde:**
  - `fiscal-service.ts:821-848` i `:863-894`;
  - `:364-370`: GET pre nove generacije radi se samo uz `proveriPreNovog`;
  - `:529-538`: stari `requestId` ispada iz liste pokušaja;
  - `sviRequestIdovi` u `ponavljanje.ts`.
- **Scenario:**
  - Pokušaj 1 dobije timeout. Slede null na t=120 i t=240, pa GET i pokušaj 2, koji postaje FISCALIZED.
  - PU potpiše pokušaj 1 na t=360. Kod PU su dva računa, kod nas jedan, sa `razlozi: []`, i 30 obilazaka worker-a ga ne nađe.
  - Isto važi kada zapis posle toga postane OTKAZAN ili REJECTED (422 na kasnijem pokušaju oslobađa prodaju bez GET-a ranijih RequestId-eva).
  - Isto važi i za zapise napravljene pre `e12e8f0`: njihov stari RequestId se gubi na prvom novom pokušaju.
  - U esir-servis podešavanjima prozor je oko 330 s od POST-a. Merenje E-08 nije videlo kasno potpisivanje (samo 3 pokušaja).
- **Fix:**
  - Naknadni GET svih RequestId-eva posle +15 min i +24 h, za zapise sa više od jednog pokušaja i za OTKAZAN. Nađen račun ide u `zabeleziDuplikat` uz alarm.
  - Uraditi `proveriSve` pre `generacija++`.
  - Stari RequestId čuvati kao pokušaj 0.
  - Detekcija rupa po `totalCounter` (predlog iz nalaza 7 koji nije urađen).

**3. Kasni ishod jednog pokušaja se primenjuje na SUBMITTING drugog.** CONFIRMED (R8)
- **Gde:**
  - `fiscal-service.ts:553-561`: proverava se samo stanje, ne i da li je SUBMITTING baš za njegov `requestId`.
  - `:605-619`: `kasniOdgovor`.
- **Scenario:**
  - Proces A zastane duže od roka slanja plus tri perioda mirovanja (npr. iscrpljen pool konekcija ili zamrznut proces). Worker B za to vreme pošalje pokušaj 2.
  - Tada stigne 422 za pokušaj 1 i zapis postaje REJECTED.
  - Zatim stigne 200 za pokušaj 2. Taj račun se upisuje kao „duplikat“ REJECTED zapisa, a prodaja se oslobađa.
  - Novi ključ K2 izdaje treći račun. Ishod: dva važeća računa za jednu prodaju.
  - Varijanta: kasni IZDAT na OTKAZAN zapis, posle izdate zamene, ponovo objavljuje `racun.fiskalizovan`.
- **Fix:**
  - Ishod primeniti samo ako je `tekuci.pokusajiSlanja.at(-1)?.requestId === requestId`; inače samo upisati kraj tog pokušaja.
  - REJECTED zapis bez rezultata treba da prihvati kasni račun ili bar zadrži prodaju, uz alarm.
  - Za OTKAZAN, ako prodaja već ima novijeg nosioca, kasni račun tretirati kao duplikat bez događaja.

**4. Refundacija avansa: zatvaranje i povraćaj nemaju isti ključ prodaje.** CONFIRMED (R7, R7b)
- **Gde:**
  - `ponavljanje.ts:41-43`: komentar kaže „dele isti ključ“, a hash sadrži `prodavnica`.
  - `fiscal-service.ts:1398` (zatvaranje) i `:1499`, `:1515-1518` (povraćaj: `prva?.prodavnica ?? ''`).
  - Brava za lanac živi samo u memoriji procesa.
- **Scenario:** avans je plaćen na `web`, a zatvara se u salonu (ili je lanac uvezen). `zatvoriAvans` i `vratiAvans` na dve instance daju dva Advance/Refund za isti novac. esir-servis ovo danas ne izlaže; problem je u jezgru.
- **Fix:** za Advance/Refund ključ bez `prodavnica` (npr. lanac plus poslednji avansni račun), ili brava u bazi po lancu.

**5. Zapis duplikata je običan FISCALIZED zapis.** CONFIRMED (R3, R4); u pg isti prozor preko `receipt_finalization` iz migracije 0006
- **Gde:**
  - `fiscal-service.ts:625-649`: `sacuvaj` i dva odvojena `dodajTok`;
  - `:961-971` (`oporavi`), `:727-751` (`objaviIzdat`), `:1098-1127` (`storno`).
- **Scenario:**
  - (a) Storno duplikata šalje `storno.izvrsen` sa `razduziZalihe: true`, iako duplikat nikad nije razdužio zalihe. Rezultat je fantomski povrat robe na stanje.
  - (b) Pad pre upisa `dovrsen`: `oporavi` objavi `racun.fiskalizovan` za duplikat, pa se zalihe razduže dvaput i kupac dobije drugi mejl.
  - (c) Duplikat Refund ili Advance računa nema put ispravke.
  - Na sandbox-u (Training) `razduziZalihe` je false, pa se zalihe tamo ne vide, ali događaj se šalje.
- **Fix:**
  - Polje `duplikatOd` u zapisu.
  - Bez `racun.fiskalizovan` za duplikat; za storno duplikata `razduziZalihe: false`.
  - `dovrsen` upisati u istoj transakciji kao INSERT duplikata.

**6. TUDJI i NEJASNO ostaju zauvek u RECONCILING, bez izlaza za operatera.** CONFIRMED (R5)
- **Gde:**
  - `ponavljanje.ts:62-63`: stroga jednakost iznosa;
  - `fiscal-service.ts:803-813`;
  - `:991` i `:997`: `otkazi` odbija.
- **Scenario:**
  - Posle timeout-a GET nađe naš račun sa 1 parom razlike. Uzrok može biti rounding; nalaz 15 je i dalje otvoren.
  - Zapis ostaje RECONCILING. `otkazi` vraća `NEDOZVOLJENA_RADNJA`, a novi ključ dobija zaglavljen zapis.
  - Isti odgovor na direktan POST daje FISCALIZED sa `neslaganje_iznosa`.
  - Račun postoji kod PU, a mi ga nikad ne objavimo.
- **Fix:**
  - Kada se razlikuje samo iznos, prihvatiti račun kao na direktnom putu.
  - Za razliku u UID-u ili ekstenziji dodati radnje `prihvati` i `odbaci` sa revizijom, uz alarm.

**7. Na 401/403, pa GET nađe račun: nalaz se odbacuje.** CONFIRMED (R6)
- **Gde:** `fiscal-service.ts:364-370`.
- **Scenario:**
  - Zapis je REJECTED, a račun je ipak potpisan.
  - Novi ključ K2/K3 → GET nađe račun → vraća se REJECTED zapis.
  - Račun se ne upisuje i ne objavljuje.
  - Prodaja je blokirana zauvek, jer REJECTED nema izlaznih prelaza.
- **Fix:** kod NADJEN upisati račun (prelaz REJECTED→RECONCILING, pa `primeniNalaz`); kod NEJASNO vratiti 409.

**8. Nalaz 4 se zatvara samo kada postoji prava porudžbina.** CONFIRMED (čitanje koda)
- **Gde:** `ponavljanje.ts:40`; esir-servis `src/api/mapiranje.ts:59` (bez `order_ref`, porudžbina je Idempotency-Key).
- **Scenario:** integracija bez `order_ref` ponovi istu prodaju novim ključem i dobije drugi račun. To je tačno scenario iz nalaza 4.
- **Fix:** `order_ref` obavezan za `live_` ključeve.

## Ostalo
- **Nalaz 10 (nije tvrđen da je ispravljen):** pokušaj ne pamti UID ni URL. Posle promene JID-a, sertifikata ili `vpfrUrl` GET može dati lažan `null`, pa se račun šalje ponovo.
- Memorijski `poKljucu` vraća zapis i kada mu je ključ drugi, suprotno ugovoru porta. pg verzija je ispravna, pa se testovi u memoriji ne ponašaju kao produkcija.
- Granica od 2 h znači da posle dužeg prekida V-PFR-a svaki zapis traži ručno `otkazi` i novi ključ.
- **Novac:** diff ne dira `teloRacuna`, `sastavljanje` ni `novac`, pa nema regresije u onome što se šalje (para, decimale). Otvoren nalaz 15 sada direktno hrani nalaz 6.

## Uslovi za sandbox
1. esir-servis na `a2353b9` sa primenjenom migracijom 0006 (OTKAZAN u CHECK, `request_id` izbačen iz identity guard-a). Bez nje drugi pokušaj pada na ES002.
2. `ESIR_RECONCILE_QUIET_MS` najmanje 120000; `rokSlanjaMs` jednak `2 × pfrTimeoutMs + 10 s`; uključen ukupni rok u `node-https-port`.
3. Pre uključivanja popraviti nalaz 3. Ispravka je jedna provera `requestId`, a API i worker su dva procesa nad istom bazom.
4. Alarm i runbook za `duplikat_kod_pu`, `tudji_racun`, `ogranicenje_ponavljanja` i RECONCILING stariji od 30 min.
5. Skripta koja posle 15 min i 24 h radi GET svih RequestId-eva za zapise sa više pokušaja. To je i merenje PU-16 i jedina zaštita za nalaz 2.
6. Ne menjati JID, sertifikat ni URL dok ima nerazrešenih zapisa.

Za produkciju treba prvo popraviti nalaze 1–7 i uvesti obavezan `order_ref` (nalaz 8).
