# Opus pregled: idempotentnost, mašina stanja, ADR 0001 (2026-12-25)

Nalazi nezavisnog pregleda. Status ispravki se vodi u tabeli na dnu.

Pregled je završen. Nisam menjao nijedan fajl u repou. Da bih proverio putanje, kompajlirao sam `src/` i test fiksture u scratchpad i napravio lažni V-PFR koji radi kao sandbox: nepoznat RequestId vraća `200 null` (E-05), nema dedupe-a (E-06), a GET vraća poslednji potpisan račun (R-135). Skripte su `(scratch)` i `(scratch)`, pokreću se sa `node repro.mjs (scratch)`. U nalazima 1, 2, 4, 5, 6 i 8 nastaju dva računa za jednu prodaju. U nalazu 7 drugi račun postoji, a niko za njega ne zna.

Tokom pregleda se pojavio neverzionisan `fiskalni-modul/esir-servis/`. Nisam ga ja napravio, neko ga piše paralelno. Pogledao sam samo 4 fajla iz njega da razrešim pitanja ugovora portova. Citati iz njega (WIP) su stanje u trenutku čitanja.

---

### 1. [CONFIRMED, repro] Period mirovanja iz ADR (d) ne postoji, a „ne postoji“ odmah pokreće novo slanje
- **Gde:** `jezgro/src/servis/fiscal-service.ts:468-487` (na 485 je `sledeciPokusaj: sad`), `jezgro/src/pfr/vpfr-connector.ts:49` (timeout 15 s), `:106`, `:115`; ADR l.29. Test `jezgro/test/servis.test.ts:111` ovo ponašanje zakucava.
- **Scenario:**
  - POST istekne posle 15 s, a V-PFR još obrađuje.
  - Operater („Proveri kod PU“) ili cron odmah pozove `proveriKodPU` i dobije `200 null`, pa zapis ide u NOT_FISCALIZED sa `sledeciPokusaj = sad`.
  - `obradiNaCekanju` šalje ponovo, i nastaju `…-1` i `…-2` sa istim RequestId-em.
  - Zapis i ne čuva vreme kraja slanja, pa mirovanje nema od čega da se računa.
- **Fix:**
  - Pri SUBMITTING upisati pokušaj `{requestId, pocetak, rokMs}`, a po završetku `kraj`.
  - Pre `kraj + mirovanje` `proveriKodPU` vraća zapis bez GET-a.
  - NE_POSTOJI tek posle dva `null` odgovora razmaknuta za bar jedno mirovanje; `sledeciPokusaj` ne ranije od druge provere.
  - 404 tretirati kao NEJASNO. Sandbox i R-135 kažu da „ne postoji“ izgleda kao `null`, a 404 češće znači pogrešnu rutu ili proxy.
  - Klijentski timeout podići na 60–120 s i izmeriti serverski rok (PU-16) pre nego što se izabere mirovanje. Test obrnuti.

### 2. [CONFIRMED, repro] PRIVREMENO i NIJE_POSLATO se šalju ponovo bez GET-a, suprotno ADR (d) „pre svakog ponavljanja“
- **Gde:** `jezgro/src/pfr/klasifikacija.ts:13` (409/429/503), `:20`; `fiscal-service.ts:354-358`, `:504-517`; `jezgro/src/servis/stanja.ts:8-9`; test `servis.test.ts:134`.
- **Scenario:**
  - Proxy vrati 503 pošto je zahtev već prosledio (okidač je PLAUSIBLE), ili stigne 409 nepoznatog značenja. V-PFR je potpisao, mi upišemo NOT_FISCALIZED i posle 30 s šaljemo ponovo.
  - U repro-u: 2 POST-a, 0 GET-ova, 2 računa.
  - Isto se dešava ako HttpPort pogrešno označi grešku kao `pre_slanja`.
- **Fix:**
  - 409 i 503 klasifikovati kao ISHOD_NEPOZNAT; PRIVREMENO ostaje samo 429, uz poštovanje Retry-After.
  - `obradiNaCekanju` za svaki zapis sa `pokusaji ≥ 1` prvo radi GET posle mirovanja, a POST ide samo na NE_POSTOJI. Za to dodati prelaz NOT_FISCALIZED → RECONCILING.
  - U `portovi/http.ts` upisati kao obavezu da `pre_slanja` znači „TLS handshake nije završen“. WIP `node-https-port.ts:73,132` to već radi (`agent:false`, `secureConnect`).

### 3. [CONFIRMED] Posle restarta usred zahteva zapisi u SUBMITTING, RECEIVED i „ključ bez zapisa“ nemaju oporavak
- **Gde:** `fiscal-service.ts:197-205` (na 204 baca U_OBRADI, na 205 vraća zapis kakav jeste), `:237`, `:324-328`; `stanja.ts:7-8`. U `src/` nema sweeper-a.
- **Scenario:**
  - Deploy ili OOM dok je POST u letu: zapis ostaje SUBMITTING zauvek. `obradiNaCekanju` gleda samo NOT_FISCALIZED, a `proveriKodPU` samo OUTCOME_UNKNOWN/RECONCILING. Operateru ostaje samo novi ključ, a to je drugi račun ako je prvi potpisan.
  - Pad između `rezervisiKljuc` i `sacuvaj`: U_OBRADI zauvek.
  - Pad posle RECEIVED: prodaja se nikad ne fiskalizuje.
- **Fix:**
  - Sweeper na startu i periodično, kroz CAS: SUBMITTING stariji od `rok + mirovanje` ide u OUTCOME_UNKNOWN pa RECONCILING, nikad direktno u NOT_FISCALIZED.
  - RECEIVED bez ijednog SUBMITTING u dnevniku ponovo ide kroz `pripremiIPosalji`.
  - Rezervacija ključa i INSERT zapisa u istoj transakciji; SUBMITTING commit-ovan pre HTTP poziva.

### 4. [CONFIRMED, repro] Idempotentnost važi po ključu, ne po prodaji; nema otkazivanja ni granice pokušaja
- **Gde:** `fiscal-service.ts:189-205`, `:504-522`; `stanja.ts:9`. ADR (d) l.27 ne kaže u šta se preslikavaju NOT_FISCALIZED, RECONCILING i ZA_PREGLED (`failed` ili `unknown`).
- **Scenario:**
  - Zapis je u RECONCILING, a integracija ili webhook pošalje istu porudžbinu novim ključem. Na primer posle 409 jer je `vremeOdluke` ponovo generisan, ili zato što vidi `failed/unknown`. Nastaje drugi račun (repro: oba računa, ista `porudzbina`).
  - V-PFR ne radi 2 h i radnja izda račun drugim uređajem. Naš red i dalje pokušava bez granice i kasnije izda još jedan.
- **Fix:**
  - Parcijalni unique index `(organization_id, prodavnica, porudzbina, vrsta, transakcija, deo) WHERE state <> 'REJECTED'`, sa eksplicitnim `deo` za legitimno više računa po porudžbini. Konflikt vraća postojeći zapis.
  - Stanje OTKAZAN, dozvoljeno samo posle GET koji kaže NE_POSTOJI.
  - Max pokušaja ili max starost zapisa vode u RECONCILING uz alarm.
  - ADR: `failed` samo za REJECTED/ZA_PREGLED; `sent/unknown` znači „ne šalji ponovo“.

### 5. [CONFIRMED, repro] `Brava` važi samo u jednoj instanci, pa nastaje dupla refundacija
- **Gde:** `jezgro/src/servis/idempotentnost.ts:25-28,50-66`; `fiscal-service.ts:176-177,568-569,623,714,796,890`; `jezgro/src/portovi/skladiste.ts:8-14` (CAS nije u ugovoru porta). WIP `esir-servis/src/fiskal/fiscal-factory.ts:200-201`: `forOrg` pravi novu instancu pri svakom pozivu.
- **Scenario:**
  - Dva procesa, ili dve instance, istovremeno refundiraju isti račun različitim ključevima. Obe vide prazno „već refundirano“.
  - Repro: 2 × Refund po 30.200,00. U istoj instanci drugi poziv ispravno dobija KOLICINA_PREKO_ORIGINALA.
  - Isto važi za `zatvoriAvans`, `vratiAvans` i `uplata`.
- **Fix:**
  - Brava u bazi oko „pročitaj već refundirano + upiši novi zapis“: `SELECT … FOR UPDATE` na redu originala ili lanca, ili advisory lock po (org, original).
  - CAS (`UPDATE … WHERE verzija = stara`) upisati kao obavezu porta. Memorijski i WIP `pg-skladiste.ts:90-100` ga već imaju.
  - Instancu keširati po organizaciji; test T-091 pustiti sa dve instance nad istom bazom.

### 6. [CONFIRMED, repro] Avans: zatvaranje ponovljeno novim ključem izdaje drugi konačni račun
- **Gde:** `fiscal-service.ts:792-794,810-811,872`; povraćaj `:898-905`. Stanje lanca vidi samo FISCALIZED dokumente (`jezgro/src/servis/avansni-lanac.ts:28-47`, `fiscal-service.ts:669-695`).
- **Scenario:**
  - `zatvoriAvans(K1)`: refundacija avansa prođe, konačni padne na timeout (RECONCILING).
  - Pozivalac ponovi sa K2. Refundacija se preuzme preko `zatvaranjeUToku`, a konačni ide pod `K2:konacni`.
  - Repro: dva Normal/Sale za jednu porudžbinu, oba FISCALIZED kod nas.
  - Isto važi za `vratiAvans` novim ključem dok je prethodni povraćaj u RECONCILING.
- **Fix:**
  - Ako `zatvaranjeUToku.kljuc !== kljuc`, vratiti 409 (ili prisilno koristiti stari ključ).
  - `preostalo` računati i iz `poLancu()` zapisa koji nisu REJECTED, kao što `refundiraj` radi na l.570-571.

### 7. [CONFIRMED kod, repro; ponašanje GET-a UNVERIFIED] Isti RequestId pri ponavljanju ne štiti (E-06), a sakriva duplikat
- **Gde:** `jezgro/src/pfr/request-id.ts:7-10`; `fiscal-service.ts:194,328,477-480`; sandbox l.20; R-135 („Get Last Signed Invoice“).
- **Scenario:**
  - Posle duplikata iz 1 ili 2 oba računa imaju isti RequestId. GET vraća jedan, a zapis ga preuzima sa `razlozi: []`.
  - Drugi račun ostaje siroče: nije u našoj bazi, ne može da se stornira kroz sistem, a zbirovi kod PU se ne slažu sa našim.
- **Fix:**
  - RequestId po pokušaju, `H(org, zapisId, pokušaj)`, upisan pre POST-a.
  - Provera ide po svim ranijim RequestId-evima; ako ih nađe više, stanje DUPLIKAT, alarm i storno.
  - Detekcija rupa po `totalCounter` po UID-u (već se parsira, `taxcore-polja.ts:88-89`), uz poseban sertifikat po ESIR-u.

### 8. [CONFIRMED, repro] Greška posle slanja završava kao krajnji REJECTED
- **Gde:** `klasifikacija.ts:19` (TLS greška postaje SERTIFIKAT bez obzira na fazu); `fiscal-service.ts:329-333` (svaka FiskalnaGreska postaje ODBIJEN), `:347-352` (TODO „novim ključem“), `:571`, `:625`. WIP `node-https-port.ts:150` zaista proizvodi `('posle_slanja','tls')`.
- **Scenario:** TLS greška pri čitanju odgovora daje REJECTED, a račun postoji. Ponovno izdavanje novim ključem pravi drugi (repro).
- **Fix:**
  - `tls` daje SERTIFIKAT samo uz `pre_slanja`, inače ISHOD_NEPOZNAT.
  - U `posalji` u ODBIJEN idu samo kodovi sa bele liste (sigurno pre slanja), sve ostalo u ISHOD_NEPOZNAT.
  - Pre novog ključa uraditi GET starim RequestId-em.

### 9. [CONFIRMED / PLAUSIBLE] Nađen račun se prihvata bez provere da je naš; RequestId i id zapisa zavise samo od klijentovog ključa
- **Gde:** `fiscal-service.ts:194-195`, `:379-385` (neslaganje iznosa samo dodaje razlog), `:479-480`; `taxcore-polja.ts:87` (`signedBy` se ne proverava); R-153. WIP `esir-servis/migrations/0001_schema.sql:107`: `receipts.id` je globalni PK, a `pg-skladiste.ts:54` ključ drži po organizaciji.
- **Scenario:**
  - Dve prodavnice istog obveznika na istom sertifikatu koriste ključ „1001:prodaja“ i dobiju isti RequestId. GET za prodavnicu B vrati račun prodavnice A, pa je prodaja B „izdata“ tuđim računom i nikad zaista fiskalizovana.
  - WIP: tenant B rezerviše isti ključ (nov je u njegovoj organizaciji), INSERT padne na `receipts_pkey`, i od tada je U_OBRADI zauvek. Tenant A tako može da blokira prodaje tenant-a B.
- **Fix:**
  - `requestId = H(org ‖ UID mesta ‖ ključ ‖ pokušaj)`; `zapis.id` neka bude UUID sa servera.
  - Pre FISCALIZED zahtevati: `signedBy`/`requestedBy` = `mesto.jid`, vrsta i transakcija iz ekstenzije brojača, `totalAmount` = naše `ukupno`. Neslaganje vodi u RECONCILING uz alarm.

### 10. [CONFIRMED kod / PLAUSIBLE posledica] Pokušaj nije vezan za identitet i adresu PFR-a
- **Gde:** `jezgro/src/provajderi/taxcore-provider.ts:47-56` (keš po `mesto.id`, nikad se ne invalidira); `vpfr-connector.ts:37`; `fiscal-service.ts:495-502,515-516` (ponavljanje preskače provere sa l.258 i 277-279); `jezgro/src/racun/sastavljanje.ts:179`.
- **Scenario:**
  - „Zameni sertifikat“ dok ima zapisa u RECONCILING: GET ide novim UID-om i dobije `null` (ako je GET vezan za UID, UNVERIFIED), pa nastaje duplikat.
  - Promena proba↔produkcija ili URL-a: keš do restarta šalje na staru adresu, a NOT_FISCALIZED šalje Training račun u produkciju.
  - Istekao sertifikat ili zaključano mesto ne zaustavljaju ponavljanje.
- **Fix:**
  - Uz svaki pokušaj čuvati `{url, otisak sertifikata, UID}`; GET i ponavljanje samo istim identitetom, inače NEJASNO.
  - Zabraniti zamenu sertifikata i promenu okruženja dok mesto ima otvorene zapise.
  - Keš po `(org, mesto, otisak, url)`.
  - U `posalji` ponoviti provere zaključanosti, roka sertifikata i vrste računa naspram okruženja.

### 11. [CONFIRMED kod / PLAUSIBLE zloupotreba] `vpfrUrl` i `sertifikatRef` su slobodna podešavanja, pa PAK ide na bilo koji host
- **Gde:** `vpfr-connector.ts:40,45,48`; `jezgro/src/domen/fiskalno-mesto.ts:25-27`; `jezgro/src/portovi/tajne.ts:8-10`; R-125 (URL iz OID-a sertifikata, dva zvanična host-a). WIP `fiscal-factory.ts:160-161` i `file-secret-store.ts:42-50` (globalni ref iz env-a).
- **Scenario:**
  - Ko može da promeni `pfr_url` (ili ubaci PFX sa podmetnutim OID-om) dobija PAK i podatke svih računa.
  - Taj host može da vraća lažno IZDAT: kod nas je račun „fiskalizovan“, a PU ga nikad nije video.
  - Ako je `secret_ref` izmenjiv, jedno mesto može da koristi tuđi sertifikat.
- **Fix:**
  - Allowlist tačno dva host-a iz R-125, vezan za okruženje i proveren prema OID-u.
  - Pinovati serverski CA (otisci za sandbox su u `izlozene-tajne.md:27-28`).
  - `SecretStore.procitaj(org, mesto)` uz KMS EncryptionContext; ref i URL ne sme da menja tenant.
  - Pre prve upotrebe proveriti `status().uid === mesto.jid`.

### 12. [CONFIRMED jezgro / PLAUSIBLE posledica] Model tenant-a iz ADR (e) nije u jezgru, a `SET LOCAL` se loše slaže sa PFR pozivom
- **Gde:** `jezgro/src/domen/zapis.ts:9-54`, `fiskalno-mesto.ts:13-30`, `jezgro/src/portovi/outbox.ts:7-16` (nigde nema `organization_id`, a ADR l.33 ga traži u svakoj poruci); `idempotentnost.ts:30` (mapa po samom ključu); `docs/requirements-matrix.md:66`.
- **Scenario:**
  - Ako se instanca deli među tenant-ima: tenant B sa istim ključem se priključi Promise-u tenant-a A i dobije njegov zapis, žurnal i buyerId.
  - Ako je ceo `izdaj` u jednoj transakciji zbog `SET LOCAL`: rollback posle POST-a briše rezervaciju, isti ključ je opet „nov“, i ide drugi POST.
  - Worker koji prolazi kroz sve tenant-e traži BYPASSRLS ili petlju po tenant-ima; ADR o tome ćuti.
- **Fix:**
  - `organizationId` u zapisu, mestu i događaju, uz proveru da se poklapaju zapis, mesto i tajna. Ključevi mapa `${org}:${kljuc}`.
  - ADR: transakcija se nikad ne drži preko PFR poziva.
  - RLS fail-closed (`current_setting` bez missing_ok); worker dobija listu organizacija kroz SECURITY DEFINER funkciju; T-100 da pokrije i worker.

### 13. [PLAUSIBLE; delom CONFIRMED u dokumentima] Rupe u tajnama u ADR (g), (f) i (h)
- **Gde:** ADR l.39-41, 46-47, 53-55; `fiscal-service.ts:293`, `:525-532`, `:1054-1055`; `docs/izlozene-tajne.md:9,23` naspram sandbox dokumenta l.10.
- **(g) Worker:** „dešifruje se samo u worker-u“ ne važi. Jezgro čita pfx i u `izdaj` (stope idu preko status poziva) i u kartici stanja. Fix: `api` samo upisuje u red; PFR pozivi i tajne samo u worker-u.
- **(g) Glavni sertifikat:** u sandbox-u radi glavni sertifikat dobavljača (portal, predaja zahteva), a izložen je zajedno sa lozinkom i PAK-om. Fix: on nikad ne ulazi u runtime; poseban .pfx po poslovnom prostoru; zamena ili opoziv pre faze 4.
- **(g) Redakcija:** nema zahteva da se `PAC` i lozinka redaktuju u logu HttpPort-a i u crash report-ima.
- **(f):** webhook HMAC nema timestamp ni nonce (replay je moguć); API ključ treba čuvati heširan; Idempotency-Key treba da važi po (organizacija, okruženje) i bez isteka.
- **(h):** S3 objekti nemaju per-tenant SSE-KMS; žurnal sa buyerId (možda JMBG) je nepromenljiv zauvek, za šta treba pravni osnov po ZZPL-u. Uz to `obrisiUvezeniLanac` briše, uprkos „ništa se ne briše“.

### 14. [PLAUSIBLE] Posle FISCALIZED idu tri odvojena upisa: zapis, outbox, lanac
- **Gde:** `fiscal-service.ts:383-388`, `:425` (TODO), `:669-695`.
- **Scenario:**
  - Greška ili pad posle FISCALIZED: događaj `racun.fiskalizovan` se ne objavi, pa sistem misli da račun ne postoji i neko ga izda ponovo.
  - Lanac ostaje bez dokumenta: `preostalo` je pogrešno, a zatvaranje novim ključem izdaje još jednu refundaciju avansa.
- **Fix:** sva tri upisa u jednoj transakciji (transakcioni outbox), ili lanac izvoditi iz zapisa; na startu posao koji idempotentno dopuni ono što fali.

### 15. [PLAUSIBLE] Iznosi i zaokruživanje u telu zahteva
- **Gde:** `fiscal-service.ts:323`, `:375-377`; `jezgro/src/domen/kolicina.ts:33-35`; `jezgro/src/pfr/taxcore-polja.ts:31,43-46`; R-077 (decimal 28,4); E-03 (porez 19,1597).
- **Scenario:**
  - Ponavljanje preko granice važenja stope: PFR primeni novu stopu, a `izdato` spaja PFR porez i našu osnovicu, pa osnovica + porez ≠ bruto. Refundacija kasnije računa starom stopom.
  - 2,5 × 10,01: mi šaljemo 25,03, tačan proizvod je 25,025, a ToEven daje 25,02. Ishod je ili 400, pa REJECTED i prodaja bez računa, ili zbir računa ≠ plaćanja.
  - Iznosi idu kao float.
- **Fix:**
  - Pre ponavljanja proveriti da su stope iste; ako nisu, posle GET koji kaže NE_POSTOJI ponovo sastaviti račun ili ga poslati na pregled.
  - PFR porez i osnovicu čuvati odvojeno od naših.
  - Kod razlomljene količine izabrati `unitPrice` do 4 decimale tako da proizvod bude tačan, ili podeliti stavku.
  - Test vektori na sandbox-u; iznose serijalizovati iz decimalnog teksta.

---

**Šta je ispravno, radi kalibracije:** prelaz RECONCILING → SUBMITTING je zabranjen (`stanja.ts:11`). Dedupe u istoj instanci radi: 10 istovremenih poziva daje 1 POST. Memorijski i WIP Postgres `sacuvaj` imaju CAS i ne dozvoljavaju promenu PFR broja. PAK i lozinka se ne loguju u jezgru.

**Minimum pre bilo kakvog automatskog ponavljanja:** nalazi 1, 2, 3, 4 i 7.

**Sitnica:** `jezgro/dist/` je lokalni build od 2026-12-13 (u gitignore-u) i nema obradu `null`; `main` u `package.json` pokazuje na njega. Nije put do duplikata, ali treba rebuild pre nego što ga `esir-servis` koristi.

## Status ispravki

| Nalaz | Status |
|---|---|
| 1 | otvoreno |
| 2 | otvoreno |
| 3 | otvoreno |
| 4 | otvoreno |
| 5 | otvoreno |
| 6 | otvoreno |
| 7 | otvoreno |
| 8 | otvoreno |
| 9 | otvoreno |
| 10 | otvoreno |
| 11 | otvoreno |
| 12 | otvoreno |
| 13 | otvoreno |
| 14 | otvoreno |
| 15 | otvoreno |
