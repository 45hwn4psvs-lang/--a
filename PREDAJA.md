# PREDAJA: fiskalni modul (ESIR) za eMost

Stanje na dan **25. 12. 2026**. Predaju piše cloud sesija „fiskalni modul“ (claude.ai/code `session_01CLYtWebq8hdPJjYidmuC9u`).
Rad se nastavlja **lokalno, na računaru vlasnika**. Sve što postoji je u ovom repou, na grani `claude/bold-mendel-hc3f4r`.
Odeljak 10 navodi ono što ne može u git: tajne i podešavanja okruženja. Tu su samo imena, nikad vrednosti.

---

## 1. Šta je ovo

Sopstveni **ESIR** (elektronski sistem za izdavanje računa) za e-fiskalizaciju u Srbiji, kao cloud servis sa javnim API-jem. eMost je prvi klijent.
- **Razred i odobrenje:** Napredni, prenosivo odobrenje.
- **PFR:** prva verzija 1.0.0 radi **samo sa V-PFR** (virtuelni PFR Poreske uprave, mTLS sa .pfx). Prvo odobrenje se traži za **internet prodavnicu / daljinsku trgovinu**.
- **Kasa u radnji (L-PFR):** dolazi kasnije, kao nova verzija i nov zahtev.

Paketi u `fiskalni-modul/`:
| Paket | Šta je |
|---|---|
| `jezgro/` | Domen: sastavljanje računa, novac (BigInt, pare), PDV, mašina stanja, idempotentnost, avansni lanac, refundacija/kopija/storno, V-PFR konektor. Bez I/O-a osim portova. |
| `esir-servis/` | NestJS modularni monolit: proces `main-api` (REST `/v1`, OpenAPI) i proces `main-worker` (slanje, provera po RequestId, naknadna provera, outbox/webhook). PostgreSQL 16 sa RLS. |
| `prikaz/` | Prikaz računa: PNG 58/80 mm, PDF A4, HTML, `.txt` žurnal, ESC/POS (CP1251). QR 40–50 mm. |
| `docs/` | Izvori, zahtevi, ADR, pregledi, dokazi, runbook, uputstva, mejl PU. |

## 2. Dokle je stiglo (sažetak)

| Oblast | Stanje |
|---|---|
| Faza 0 (izvori, zahtevi, pitanja) | **Gotovo**: `docs/sources.md`, `requirements-raw.md` (R-001..R-156), `requirements-matrix.md`, `pitanja.md`, `registar.md`, `odgovori-iz-propisa.md` |
| ADR faze 1 | **Prihvaćen po nalogu vlasnika**: `docs/adr/0001-faza1-odluke.md`, tačke (a)–(j) i dopune |
| Veza sa V-PFR sandbox-om | **Radi i provereno** (dokazi E-01..E-10 u `docs/dokazi/sandbox-2026-12-25.md`) |
| Jezgro | Napisano, testirano, **7 Opus pregleda** (`docs/pregledi/`) |
| esir-servis (API + worker + PG RLS) | Napisano i testirano. Sandbox: **DA**. Produkcija: **NE** (vidi odeljak 6) |
| Prikaz računa | Gotovo, testirano. **Nije provereno na fizičkom štampaču** |
| 17 uzoraka za odobrenje | Probne serije prošle bez greške PFR-a (proba 3: `docs/dokazi/proba-uzorci3/`). **Prava serija čeka IB** (odeljak 5) |
| Testovi opterećenja | Urađeni do 1M računa (`esir-servis/perf/RESULTS.md`). Test na **4M nije urađen** |
| Mejl PU sa 7 pitanja | Nacrt u Gmail-u vlasnika i u `docs/mejlovi/01-pu-pitanja.md`. **NIJE poslat**, šalje se samo uz odobrenje vlasnika |

## 3. Odluke i reči vlasnika (doslovno, sa datumom)

Vlasnik piše glasom, pa su moguće greške u kucanju. U zagradi je kako je poruka pročitana.

**Ranije sesije (pre 25. 12. 2026), sažeto iz predaje:**
- razred Napredni;
- bez čitača kartica;
- štampa A4 i termalna;
- samo fiskalizacija;
- poredak pravila: fiskalna mesta;
- kasir se prikazuje punim imenom;
- brojevi se mogu kopirati;
- dizajn radi sesija „eMost javna aplikacija“ (`session_01CLYtWdwLNEKX9mtUWTP7eV`): fiskalni modul šalje tehnički zadatak, a ona vraća dizajn.

**25. 12. 2026:**
- **Povelja (charter):** zalepljena kao poruka vlasnika. Ključna pravila su prepisana u odeljak 4.
- „upiši sve lozinke, uradi sve što treba, počni produkciju, treba mi taj program, kreni odmah.“
- „Mislio sam na produkciju rada, ne na produkciju toga. Tako da, naravno, test, obuke, sve što treba, pripremanje mailova, poreskoj da smo završili, slanje testova i tako dalje.“ Ovo znači **ne** živu fiskalizaciju.
- „Ja verujem da sve što nam treba postoji u dokumentaciji, tako da ne bih ništa pitao što može da se riješi bez njih.“ PU se ne pita ono što piše u dokumentaciji.
- „Sve ti sam uradi imaš mije izricito odobrenje“: koraci na portalu.
- „Nemo Loft mi radimo za sada samo virtualni“ (= nemoj L-PFR, za sada samo V-PFR), zatim „Lpfr radimo naknadno“.
- „nastavi, javi kad su uzorci gotovi“.
- „treba nam i mogućnost štampanja žurnala, odnosno i tog tekstualnog dokumenta, pored PDF-a, kreiranja PDF-a, kao što to radi Minimax.“ Urađeno: `.txt` i ESC/POS.
- „Slanje na mail ali to su funkcionalnosti aplikacije“: bogata dostava je u eMost-u. ESIR ima samo minimalnu elektronsku dostavu (ADR dopuna).
- „Testovi to uraditi kasnije možeš li mi pripremiti adresu i šta treba ca uradim“.
- „Dok ja to radim, ispravi nalaze iz Opus pregleda“.
- „Verzija softvera još je beta“ / „Ili dev“. Odgovor i preporuka: na portal se upisuje **1.0.0**.
- Preko sesije eMost: „Pa usaglasi se da prati minimax to mora tako“ i „I taj princip prenosimo i na nas fiskalni modul“. Za fiskalni račun PDV računa PFR, ne Minimax (odeljak 8).
- „Novi testovi i brzina rada sa velikim brojem racuna“, „ubrzaj slanje obaveštenja eMost-u“, „ubrzaj i ostala uska grla iz testova“, „kreni čim završe testovi“.
- „Mi trebamo da budemo postojani na 4 miliona.“ Pročitano kao 4 miliona računa u bazi. **UNVERIFIED**: možda je mislio 4M mesečno ili godišnje, treba pitati.
- „Kupci mogu imati ili brojeve, ili imena, ili prosto redosled za čekanje … nekada se radi sa anonimnim kupcima.“
- „pošalji eMost sesiji zahtev za ekran povraćaja“.
- „Proveri memoriju i obriši stvari koje ti ne trebaju od ranije.“
- „Pokrenuo sam drugog agenta koji će preuzeti ovu sesiju, tako da mu prepusti sve … apsolutno sve da se nastavi dalje da se radi.“
- Preko sesije eMost: „ECR fiskalni modul razvoj kontaktiraj ovu sesiju i pokreni je ponovo u ovoj grupi sa svim saznanjima koje ima tamo da nastavimo dalje da radimo lokalno, a ne u Cloudu.“

**Odluke koordinatora** (u ADR-u i pregledima; vlasnik ih nije osporio):
- Ručno razrešavanje nepoznatog ishoda je uklonjeno iz 1.0.0 (`docs/pregledi/2026-12-25-opus-pregled-6.md`, „Odluka koordinatora“).
- Sandbox šalje stvarne vrste računa, ne Training.
- Elektronska dostava je u ESIR-u minimalna.

## 4. Pravila koja važe (povelja, ukratko)

- **Komunikacija:** odgovara se na srpskom, tehnički termini na engleskom. Prvo rezultat, kratko. Pitanje se postavlja samo kad nešto blokira, i to jedno.
- **Ne izmišlja se:** zakoni, rokovi, takse, nazivi polja, kodovi grešaka, podaci registra. Sve što nije provereno nosi oznaku **UNVERIFIED**. Izvori (verzija, datum, URL) idu u `docs/sources.md`.
- **Računi:** nikad dva računa za jednu prodaju, nikad izgubljen račun, nikad izmena izdatog računa (ispravka samo refundacijom). Poreske oznake se nikad ne zakucavaju u kod, uzimaju se sa PFR-a.
- **Tajne:** nikad se ne loguju sertifikati, lozinke, PAK, API ključevi ni puni podaci kupca. Kredencijali se šifruju po tenantu.
- **Pregledi:** novčani obračun, idempotentnost, mašina stanja, izolacija tenanta, bezbednost i svaki ADR prolaze **Opus max pregled pre spajanja**. Ko piše kritičan kod, taj ga ne pregleda. Najviše 3 subagenta, nikad dva na istom fajlu.
- **Posle svake izmene:** build, typecheck, lint i testovi; izveštaj počinje rezultatom.
- **Bezbednost PFR-a i podataka:** testovi nikad ne zovu produkcijski PFR. Nikad pravi podaci kupaca. Nema žive fiskalizacije pre rešenja PU.
- **Commit i push:** samo na `claude/bold-mendel-hc3f4r`, bez PR-a dok vlasnik ne traži.

## 5. Šta je u toku i sledeći koraci (redom)

1. **IB broj sa portala** blokira pravu seriju uzoraka. Vlasnik pravi prijavu za odobrenje na `https://tap.sandbox.suf.purs.gov.rs`:
   - „Пријава на окружење за тестирање“ → „Пријава безбедносним елементом“ → CAPTCHA;
   - „Развојно окружење“ → „Моје пријаве за одобрење“ → „Додај нови производ“ (ЕСИР, „eMost ESIR“);
   - „Започни ново одобрење“ (verzija **1.0.0**).

   Uputstva: `fiskalni-modul/docs/uputstva/ib-sa-portala.md` i `lokalna-sesija-ib.md`.
   - **Pažnja:** ekran posle prijave cloud sesija **nikad nije videla**, jer je CAPTCHA blokira. Nazivi menija su iz TAP pomoći.
   - Portal posle izbora sertifikata traži Cloudflare CAPTCHA, a nju štiklira čovek.
2. **Prava serija od 17 uzoraka** (U-01..U-17; U-18 L-PFR nije potreban):
   ```
   cd fiskalni-modul/esir-servis
   ESIR_IB=<IB> ESIR_VERZIJA=1.0.0 ESIR_SANDBOX_ENV=<put do sandbox.env> npm run uzorci -- <izlazni folder>
   ```
   Uslovi iz Opus pregleda 5–7:
   - novo pokretanje, bez `--pokretanje`, nad čistom bazom;
   - jedan worker;
   - sandbox org **bez** webhook adrese;
   - ništa se ne izdaje istim sertifikatom van servisa tokom serije;
   - RECONCILING se samo čeka, nikad reject;
   - između originala i refundacije ili storna sačekati jedan krug workera;
   - stati na prvi alarm `rupa_u_brojacu`, `duplikat_kod_pu` ili `potrebna_rucna_intervencija`.

   Posle serije: proveriti `results.json` i slike, pa predati u tehničkom delu prijave. Predaju odobrava vlasnik.
3. **Ispravke iz Opus pregleda 7** (webhook isporuka; produkcijski blokeri 1–4, zatim 5, 6, 8): `docs/pregledi/2026-12-25-opus-pregled-7.md`.
4. **Ubrzanje uskih grla:** kod je napisan i commit-ovan u 9acfab0, i testovi prolaze. **Nije izmereno i nije Opus-pregledano.** Izmene:
   - worker radi paralelno po prodaji, sa ograničenjem po org-u i po PFR host-u (8);
   - TLS kontekst se kešira;
   - 429 kad org ima više od 64 zahteva u toku, 503 kad istekne pool;
   - istorija koristi keyset paginaciju;
   - migracije 0019 i 0020.

   Sledeće, redom:
   - (a) Opus max pregled diff-a `e875a0b..9acfab0` (charter);
   - (b) `perf/burst.ts` i `perf/fairness.ts` da poštuju `Retry-After`;
   - (c) ponoviti nalet, mešavinu grešaka, pravednost, merenja na 1M i smoke;
   - (d) dopisati testove za keep-alive, odgovore 429 i 503 i ograničenja workera.

   Pažnja:
   - tekstualna pretraga traži collation `und-x-icu` u bazi;
   - ograničenje od 8 po PFR host-u važi za sve org-ove zajedno, jer je V-PFR host jedan.
5. **Test na 4M računa** (zahtev vlasnika): u oblaku je učitano 4.000.000 računa (oko 29 GB, PG data dir 38 GB), ali **ništa nije izmereno**. Ta baza ostaje u oblaku i ne prenosi se. Lokalno se pravi ponovo sa `npm run perf:pg` i `npm run perf:seed` (posle 0019 seed ide oko 7.000 računa/s), pa `npm run perf:big`. Treba oko 40 GB slobodnog diska.
6. **Za eMost** (dogovoreno, nije urađeno), u `esir-servis`:
   - `buyer.id_masked` u odgovorima i izbacivanje punog `buyer.id` iz odgovora POST i GET. Predložena maska: šifra + `•••••` + poslednje 4 cifre, npr. `20:•••••6789`. Pre puštanja javiti tačan oblik.
   - Traženje računa po PFR broju i po `order_ref`, sa `refunded_quantity` po stavci. Tačan oblik poslati eMost sesiji.
7. **Mejl PU** (7 pitanja): poslati tek uz odobrenje vlasnika.
8. **Kasnije:**
   - L-PFR adapter i nova verzija;
   - pun šifarnik ID kupca (sada samo 10, 11, 12, 20, 30);
   - provera na fizičkom štampaču;
   - `docs/analysis.md` i procena;
   - eMost pitanje EM-01;
   - odluke vlasnika o Shopify zalihama i ekranima e-most v4.

## 6. Šta blokira produkciju

- **Opus pregled 7:**
  - #1 refund event može stići pre sale event-a;
  - #2 SKIP LOCKED gate (pre više workera);
  - #3 kolizija `secret_ref` (potpis tuđom tajnom);
  - #4 org bez webhook adrese ostaje u petlji.

  Pre puštanja i #5 SSRF, #6 NOTIFY, #8 gubitak `racun.greska`.
- **Rešenje PU** o odobrenju: bez njega nema žive fiskalizacije.
- **Pravni stavovi, UNVERIFIED:**
  - šifre avansa 12/13 (oslobođeno / van PDV-a);
  - pravilo poreza pri 20 % (sandbox nema tu stopu);
  - refundacija po nižoj ceni od originala;
  - refundacija računa drugog ESIR-a;
  - .pfx obveznika u cloudu (PU-09);
  - server u EU (PU-14);
  - dozvoljeno odstupanje sata (PU-17).
- **Odvojen sertifikat po ESIR-u:** isti JID ne sme da koristi i Minimax, inače detekcija rupa u brojaču daje lažne alarme.

## 7. Pravila PU i izvori (najvažnija; pun spisak u `docs/requirements-raw.md` i `docs/sources.md`)

| Pravilo | Izvor | Status |
|---|---|---|
| ESIR mora imati rad sa L-PFR „осим у случају интернет продавнице“ | TAP ESIR upitnik | Provereno; zato je 1.0.0 samo za internet prodavnicu |
| Promena odobrenog elementa traži nov zahtev | Uredba o registru elemenata EFU (32/21), čl. 9 | Provereno |
| Elektronska dostava samo uz saglasnost kupca, osim isključivo internet prodaje | Pravilnik 31/21 čl. 13 st. 2 | Provereno |
| ESIR mora podržati elektronsku dostavu za sve vrste računa | TAP upitnik, R-115 | Provereno |
| Elektronski račun: link umesto QR-a | TAP „Printing Receipts Is Not the Only Option“, R-155 | Provereno |
| ID kupca obavezan na refundaciji | TAP „ИД купца“, R-042 | Provereno |
| Avans: konačni račun ima „Плаћено авансом“, „ПДВ на аванс“, „Преостало за плаћање“; PFR-u se šalje plaćanje za ostatak | TAP primer avansa (`docs/dokazi/pu-primeri/`) | Provereno na sandbox-u (U-17, E-10) |
| Nazivi avansa „10: Аванс“ … „13: Аванс“ | TAP, R-083 | Šifre 12/13 po kategoriji: **UNVERIFIED** |
| PU odlučuje u roku od 15 dana | Uredba | Provereno |
| Izmena Zakona 80/26 menja samo čl. 12 st. 5–6, stupa na snagu 8. 9. 2026 | Sl. glasnik | Datum izračunat |
| Važeća verzija tehničkog uputstva, taksa | — | **UNVERIFIED** (pitanje u mejlu) |

**Sandbox činjenice** (`docs/dokazi/sandbox-2026-12-25.md`):
- **Endpoint-i:** host `vsdc.sandbox.suf.purs.gov.rs`; `GET /api/v3/status`, `POST /api/v3/invoices` sa headerom `RequestId` (najviše 32 znaka, inače 2804) i `PAC`, `GET /api/v3/invoices/{RequestId}`.
- **Nepoznat RequestId:** daje 200 sa telom tačno `null`.
- **Nema dedupe-a po RequestId:** isti RequestId pravi nov račun.
- **Prekid zahteva:** prekid posle 1,5 s ipak bude potpisan, prekid na 0,5 s nije.
- **Stope:** Ж 19 %, A 10 %, F 11 %, E 6 %, P 0,5 %, T 2 %, N/C 0. **Nema 20 %.**
- **Porez:** `taxItems.amount` ima 4 decimale. Pravilo: po stavci `round4(ukupno × p/(100+p))`, zbir po oznaci, pa `round2` half-up (E-09).

## 8. Dogovori sa eMost-om (sesija „eMost javna aplikacija“)

- **PDV:** fiskalni račun računa PFR, ne Minimax. eMost uzima PDV po stopi iz našeg odgovora (`tax_items`, od PFR-a). Kad se Minimax G−N razlikuje od tog iznosa, račun ne ide automatski, nego ga rešava osoba. Pri 20 % i 10 % se jedna stavka slaže sa G−N. Rupa pri 20 % (G u parama ≡ 3 mod 6) je slučaj za osobu.
- **E-056 Povraćaj robe:**
  - Zadatak je poslat, eMost vraća dizajn.
  - Odgovoreno je na 7 pitanja:
    - umanjen iznos: nema, slučaj ide osobi;
    - dostava: kao stavka;
    - avans: `POST /v1/advances/:chainId/refund`;
    - računi iz Minimax-a: ostaju u Minimax-u;
    - čitanje originala: `GET /v1/receipts/:id`, traženje je planirano;
    - ID kupca: maska;
    - plaćanja: bilo koji način, zbir mora biti tačan.
  - Ispravka prethodnog zadatka: referenca je `original_invoice_number`, a `index` počinje od 0.
- **Planirano za eMost:** `buyer.id_masked` (eMost prihvatio) i traženje po PFR broju i `order_ref` sa `refunded_quantity`.
- **Žurnal:** da li ga eMost čuva ili čita od nas po potrebi, odlučuje vlasnik. Do tada se ništa ne menja.

## 9. Kako se pokreće, gradi i testira

Potrebno: Node 22, PostgreSQL 16 (binarni fajlovi u PATH-u ili `/usr/lib/postgresql/16/bin`), za `prikaz` Playwright Chromium i DejaVu fontovi.

```
# jezgro
cd fiskalni-modul/jezgro && npm ci && npm run build && npm run typecheck && npm test

# prikaz
cd fiskalni-modul/prikaz && npm ci && npm run build && npm test
npm run render -- <odgovor.json> <izlazni folder>

# esir-servis
cd fiskalni-modul/esir-servis && npm ci
npm run pg:test:start          # lokalni PG16 klaster za testove (.pg-test/)
npm run build && npm run typecheck && npm run lint && npm test
npm run db:migrate             # migracije 0001–0020
npm run openapi                # regeneriše openapi.json
npm run sandbox:smoke          # jedan račun na sandbox-u (treba sandbox.env, odeljak 10)
npm run uzorci -- <folder>     # 17 uzoraka (ESIR_IB, ESIR_VERZIJA)
npm run avans:100              # provera avansa 100 %
npm run perf:*                 # testovi opterećenja, vidi perf/RESULTS.md
```

U oblaku su trebale i promenljive `NODE_USE_ENV_PROXY=1` i `ESIR_EXTRA_CA_FILES=<CA proxy-ja>`. **Lokalno nisu potrebne** jer nema proxy-ja.

**Poslednji brojevi testova (9acfab0):** jezgro 268/268, esir-servis 230/230, prikaz 50/50. Typecheck, build i lint su čisti.

## 10. Šta postoji SAMO u okruženju oblaka (imena, ne vrednosti)

| Šta | Čemu služi | Lokalno |
|---|---|---|
| `AD7J2TPR-DeveloperAuthenticationCertificate.pfx` | Glavni sertifikat dobavljača (JID AD7J2TPR) za V-PFR sandbox i portal | Vlasnik ga ima na Mac-u. Za servis ga staviti van repoa |
| `dev-auth.pem` | Isti sertifikat i ključ u PEM obliku (za curl) | Izvesti iz .pfx lokalno, van repoa |
| `Sandbox_SUF_RCA.cer`, `Sandbox_SUF_Issuing_CA_1.cer` | CA lanac sandbox-a (javni, nisu tajna) | **U repou:** `fiskalni-modul/docs/sertifikati-sandbox-ca/` |
| `sandbox.env` sa `ESIR_SANDBOX_PFX` (putanja), `ESIR_SANDBOX_PFX_LOZINKA`, `ESIR_SANDBOX_PAK`, `ESIR_SANDBOX_JID` | Sve što treba `sandbox:smoke`, `uzorci`, `avans:100` (putanja do fajla ide kroz `ESIR_SANDBOX_ENV`) | Vlasnik pravi fajl sa `chmod 600`, van repoa. Lozinka i PAK su u mejlu PU |
| `ESIR_IB`, `ESIR_VERZIJA` (1.0.0), `ESIR_VERZIJA_IZRICITA` | ESIR broj na računu | Postavlja se pri pokretanju |
| `ESIR_WEBHOOK_<REF>_SECRET` | HMAC tajna za webhook po tenantu | Samo kad se podese webhook adrese |
| Mrežna pravila oblaka | Dozvoljeni host-ovi (`vsdc.sandbox.suf.purs.gov.rs`, `api.sandbox…`, `tap.sandbox…`, `svc.sandbox…`, `devesdc.sandbox…`, `www.purs.gov.rs`, `pravno-informacioni-sistem.rs` …) | Lokalno nema ograničenja |
| Gmail nacrt mejla PU | U Gmail nalogu vlasnika | Tamo |
| Lokalni PG klasteri (`.pg-test/`, perf) | Test baze | Prave se ponovo skriptama |

**Izložene tajne:** lozinka i PAK za sandbox su bili zalepljeni u chat. Zapisano je u `docs/izlozene-tajne.md`, bez vrednosti. To važi samo za sandbox. Za produkciju treba nov sertifikat.

## 11. Probni računi izdati na test okruženju (sandbox, JID AD7J2TPR, nijedan nema poresko dejstvo)

| Brojevi `AD7J2TPR-Dt1Ov2o0-…` | Šta |
|---|---|
| 1 | Prvi račun za obuku (1/1ОП) |
| 2 | Test duplikata (isti RequestId daje nov račun) |
| 3–16 | Merenja kašnjenja i prekida, smoke |
| 17, 18 | Smoke posle ispravki |
| 19–35 | Proba 1, 17 uzoraka (ESIR 0/1.0.0) |
| 36–52 | Proba 2, 17 uzoraka |
| 53 | Smoke |
| 54–70 | Proba 3, 17 uzoraka (`docs/dokazi/proba-uzorci3/`) |
| 71–76 | Provera PDV pravila van servisa (E-09) |
| 77 | Smoke |
| 78–80 | Avans 100 % (E-10) |
| 81 | Smoke |
| 82–111 | Merenje na sandbox-u, 30 računa za obuku (perf) |
| 112 | Smoke |
| 113+ | Eventualni smoke-ovi agenta na brzini |

Brojevi 82–111 i 113+ su izvedeni iz redosleda, nisu pojedinačno zapisani. Tačan spisak daje GET sa sandbox-a.

## 12. Poznate greške i zamke

- **Taj sandbox sertifikat koriste i cloud agenti:** računi izdati van servisa (npr. 71–76) u servisu izgledaju kao rupa u brojaču.
- **RequestId:** duži od 32 znaka daje grešku 2804 (out of range). UUID se šalje bez crtica.
- **`agent:false` u Node https:** zaobilazi proxy (problem samo u oblaku).
- **Testovi PG-a:** test baza se pravi ponovo. Neki testovi su ranije bili flaky pod opterećenjem (istovremeno zatvaranje avansa); posle ispravki prolaze.
- **`prikaz`, ESC/POS:** kodna strana CP1251; za 58 mm Font B, 42 kolone. Nije provereno na štampaču.
- **Webhook:** tenant bez adrese drži događaje na čekanju (nalaz #4 iz pregleda 7).
- **Ekran portala posle prijave nije viđen:** nazivi su iz pomoći. Ako se razlikuju, verovati ekranu.
- **Lint esir-servisa** pada na `perf/out` ako postoje privremeni fajlovi (out je u .gitignore).
- **Ručno razrešavanje nepoznatog ishoda ne postoji:** runbook je `docs/runbook/nepoznat-ishod.md`.

## 13. Mapa dokumenata

- `fiskalni-modul/docs/predaja/povelja-izvorni-prompt.md`: **povelja (izvorni prompt vlasnika), doslovno**. Čitati prvo.
- `fiskalni-modul/docs/predaja/poruke-vlasnika.md`: sve poruke vlasnika iz cloud sesije, hronološki, bez tajni.
- `fiskalni-modul/PROMPT-razvoj.md`, `fiskalni-modul/PROMPT-izrada-jezgra.md`: raniji promptovi.

- `fiskalni-modul/docs/adr/0001-faza1-odluke.md`: sve arhitektonske odluke.
- `fiskalni-modul/docs/pregledi/`: Opus pregledi 1–7 (nalazi, presude, uslovi).
- `fiskalni-modul/docs/dokazi/`: sandbox dokazi E-01..E-10, proba 3, PDV računi, primeri PU, repro testovi pregleda (`repro/`).
- `fiskalni-modul/docs/uzorci-katalog.md`: U-01..U-18.
- `fiskalni-modul/docs/mejlovi/01-pu-pitanja.md`: 7 pitanja za PU.
- `fiskalni-modul/docs/runbook/nepoznat-ishod.md`.
- `fiskalni-modul/docs/uputstva/`: IB sa portala, lokalna sesija.
- `fiskalni-modul/esir-servis/perf/RESULTS.md`: opterećenje i uska grla.
- `fiskalni-modul/esir-servis/openapi.json`: javni API.
