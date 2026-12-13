# Prompt za izradu: fiskalno jezgro (bez ekrana), paket `fiskalni-modul/jezgro/`

> Radni nalog za agenta koji sada piše kod; radi odozgo nadole. Osnova: `PROMPT-razvoj.md` (odluke do
> 13. 12. 2026, **PR**), `CANVAS-NALOG-fiskalni-racuni.md` (**CN**), `ANALIZA-konkurencije.md` (**AK**).
> Pre koraka 0 pročitaj PR 2, 2a, 2b, 4, 5, 8 i CN 1.1, 1.3, 1.4, 2, 3, 4, 8; ovde se ne ponavljaju.

## 1. Cilj i šta nije deo ove faze

**Cilj:** samostalan TypeScript paket `fiskalni-modul/jezgro/` sa fiskalnim jezgrom našeg ESIR-a
(klasa Napredni, sa avansom): pravila rutiranja, sastavljanje računa do pare, veza sa PFR-om
(V-PFR sada, L-PFR kao prazan konektor), idempotentno izdavanje sa stanjima, refundacija, kopija,
storno i avansni lanac. Paket se kasnije prenosi u e-most (`novv-dev/e-most`, modul Računi) uz
minimalne izmene: bez okvira, bez drajvera baze, bez Shopify SDK-a. Skladište, HTTP (mTLS), vreme,
log, tajne i čitanje sertifikata su iza interfejsa (portova).

**Nije deo ove faze:** ekrani, React/Preact, POS UI extension i tekstovi na ekranu (dizajn radi
sesija e-mosta); štampa i prikaz računa (termalni HTML/PNG, A4 PDF, QR), ovde se `journal` samo čuva
netaknut; presek stanja, izvoz za knjigovođu, upis u Minimax (kombinacija B, `TODO(Seyfor)`), SEF;
preslikavanje Shopify porudžbine u naš zahtev; prava implementacija mTLS klijenta, baze, šifrovanja
tajni i čitanja `.p12/.pfx` (portovi, radi e-most); L-PFR, agent i fiskalna kutija (PR 7a), osim
interfejsa i praznog konektora; bilo kakav stvarni mrežni poziv, pravi sertifikat ili tajna.

## 2. Gde smo

Dokumentacija je gotova (PR, CN, AK; `ekrani/` je samo skica sadržaja, **nije** dizajn). Izgled radi
sesija e-mosta i vraća ga kasnije. Repo e-mosta nije dostupan iz ove sesije, pa jezgro gradimo ovde
(repo `--a`, grana `claude/bold-mendel-hc3f4r`). Zvanična TaxCore dokumentacija (`docs/` iz PR) nije u
repou i nema sandbox sertifikata: sve o TaxCore API v3 što ne piše u PR/AK je `TODO(sandbox)` (korak 6).

## 3. Okvir, raspored i javni API

- Node 22, ESM, TypeScript `strict` + `noUncheckedIndexedAccess`, `NodeNext` (uvozi sa `.js`), vitest.
  Samo razvojne zavisnosti (`typescript`, `vitest`, `@types/node`), **nula u radu**; `package-lock.json`
  se komituje, `node_modules/` ne. Skripte: `build`, `typecheck` (`tsc --noEmit`), `test` (`vitest run`).
- Iznosi su **uvek** celi brojevi para (`Para`, brendiran `number`, `Number.isSafeInteger`); decimalni
  oblik postoji samo u `pfr/taxcore-polja.ts`.

```
fiskalni-modul/jezgro/  package.json tsconfig.json vitest.config.ts README.md
  src/index.ts          javni API (samo izvozi)
  src/testing.ts        memorijski portovi i lažni PFR (i za testove e-mosta)
  src/domen/            novac kolicina vreme tipovi fiskalno-mesto pravilo zahtev zapis avans greske
  src/mapiranje/        poreske-oznake placanja
  src/rutiranje/        pravila
  src/racun/            sastavljanje popust kupac provera-iznosa
  src/pfr/              pfr-connector taxcore-polja vpfr-connector lpfr-connector klasifikacija request-id
  src/provajderi/       fiscal-provider taxcore-provider minimax-provider
  src/servis/           fiscal-service stanja idempotentnost refundacija avansni-lanac uvoz-avansa zalihe
  src/portovi/          skladiste http sat log outbox tajne sertifikat
  src/memorija/         memorijske implementacije portova (izvoz samo kroz testing.ts)
  test/                 *.test.ts po modulu + fiksture lažnih PFR odgovora
```

**Javni API (`index.ts`):** tipovi domena; `FiscalService` (`izdaj`, `refundiraj`, `kopija`,
`storno`, `otvoriAvans`, `dodajUplatu`, `zatvoriAvans`, `uveziAvans`, `proveriKodPU`,
`obradiNaCekanju`, `proveriVezu`); `izaberiFiskalnoMesto`; `proveriPodesavanje`; interfejsi
`FiscalProvider`, `PfrConnector`, `MinimaxPort` i svi portovi. Ništa drugo.

**Imenovanje:** domen i ono što korisnik vidi na srpskom, ASCII bez dijakritika u identifikatorima
(`FiskalnoMesto`, `AvansniLanac`, `delimicno_zatvoren`); nazivi iz PR ostaju tačno takvi
(`FiscalProvider`, `TaxCoreProvider`, `MinimaxProvider`, `PfrConnector`, `VpfrConnector`,
`LpfrConnector`, `FiscalService`); portovi i tehnika na engleskom (`HttpPort`, `Clock`, `Logger`,
`SecretStore`); TaxCore vrednosti na žici engleske (`Normal`, `Sale`). Kodovi statusa su stabilni
(`'izdat'`), tekst za ekran daje e-most.

## 4. Domenski model (piše ga korak 2; dopunjuje se samo kad korak traži)

- `Para`; `Kolicina` (celi broj hiljaditih delova, najviše 3 decimale); `Stopa` (stoti delovi procenta).
- `VrstaRacuna` (`invoiceType`): `Normal | Proforma | Copy | Training | Advance` (ekran: Promet,
  Predračun, Kopija, Obuka, Avans); `Transakcija`: `Sale | Refund`; `VrstaPlacanja` 0..6: `Other,
  Cash, Card, Check, WireTransfer, Voucher, MobileMoney` (6 = instant).
- `PimOznaka`: `S20 | S10 | Z | E | OE` (za `Z` i `E` obavezan `osnovOslobodjenja`); `PoreskaOznakaPU`
  je string iz PFR statusa (Ђ, Е, Г, А…), **nikad zakucan**; `PoreskeStope`: snimak iz `status`
  (oznaka, stopa, naziv, kategorija, `vaziOd`, `preuzeto`).
- `FiskalnoMesto`: `id`, `naziv`, `sistem: 'emost' | 'minimax'`, `firma {pib, naziv}`; za `emost`:
  `poslovniProstor`, `uredjaj`, `pfr: 'v-pfr' | 'l-pfr'`, `okruzenje: 'proba' | 'produkcija'`,
  `sertifikatRef` (ključ u `SecretStore`, nikad bajtovi), `vpfrUrl`, `jid`, `sertifikatVaziDo`; za
  `minimax`: `nalog`, `organizacija`, `blagajna`. ESIR: `resenjePU? {broj, ibEsir, verzija}`; bez
  njega je `emost` mesto u `produkcija` zaključano (CN 1.1 A).
- `Pravilo`: `redniBroj`, `prodavnica?`, `kanal?` (`sajt | pos | b2b | rucno`), `lokacija?`,
  `vrstaRacuna?`, cilj `fiskalnoMestoId | 'za_pregled'`, `stampa` (`a4 | termalno-80 | termalno-58`), `vaziOd`.
- `ZahtevZaRacun` (neutralan, bez Shopify tipova): `kljucIdempotentnosti`; prodavnica, kanal,
  lokacija, porudžbina; `vremeOdluke` (uplata za sajt, transakcija za POS); `kasir` (ime i prezime,
  za internet „WEB KASA“); stavke (naziv sa jedinicom mere, GTIN?, šifra, količina, cena u parama,
  `pimOznaka?`); popust na računu; plaćanja (naziv iz prodavnice, iznos, kusur); `kupac?` (`buyerId`,
  `buyerCostCenterId`); `ocekivaniIznos`; `napomena` (broj porudžbine, u svakom dokumentu); `posTime?`.
- `StanjeObrade` (PR 4): `RECEIVED, SUBMITTING, FISCALIZED, REJECTED, NOT_FISCALIZED,
  OUTCOME_UNKNOWN, RECONCILING` + `ZA_PREGLED` (zaustavljeno pre PFR-a). `StatusRacuna` (CN 2):
  `izdat | u_obradi | odbijen | ishod_nepoznat | za_pregled`, iz stanja jednom funkcijom
  (RECEIVED/SUBMITTING/NOT_FISCALIZED → u_obradi; OUTCOME_UNKNOWN/RECONCILING → ishod_nepoznat).
- `RazlogZaPregled` (CN 8 + rutiranje), svaki sa jednom rečenicom detalja: `stavka_bez_stope`,
  `nepoznato_placanje`, `ishod_nepoznat`, `neslaganje_iznosa`, `avans_ne_odgovara_konacnom`,
  `sertifikat_istekao`, `nema_pravila`, `mesto_zakljucano`, `konacni_nije_izdat_posle_refundacije`.
- `ZapisRacuna` (oblik `fiskal.racuni`, PR 2b): provajder, mesto, vrsta, transakcija, PFR broj
  (`JID-JID-brojač`), brojač, `sdcDateTime`, iznos, porezi po oznaci, plaćanja, kasir, porudžbina,
  prodavnica, kanal, lokacija, `verificationUrl`, `journal` **tačno kako je stigao (CRLF ostaje)**,
  referentni broj i vreme, `lanacId?`, `requestId`, ključ i heš tela, stanje, razlog, pokušaji.
  Nepromenljiv posle PFR broja. `ZapisToka`: dnevnik samo za dodavanje, **bez tajni**.
- `AvansniLanac`: dokumenti lanca; po oznaci uplaćeno, zatvoreno, preostalo; `stanje: otvoren |
  delimicno_zatvoren | zatvoren`; `fiskalnoMestoId`; `uvezen`, `izvorniSistem?`.
- `greske.ts`: jedna klasa sa stabilnim `kod` (`KLJUC_DRUGO_TELO`, `REFUNDACIJA_BEZ_KUPCA`,
  `BEZ_REFERENCE`, `KOLICINA_PREKO_ORIGINALA`, `AVANS_ZATVOREN`, `AVANS_CEO_UPLACEN`, `ZBIR_NULA`,
  `SPECIFIKACIJA_NE_ODGOVARA`, `LPFR_USKORO`, `IZDAO_MINIMAX`…). Testovi proveravaju `kod`, ne tekst.

## 5. Koraci (svaki: kod + testovi, `npm run typecheck && npm test` zeleno, pa komit i push)

**Korak 0. Kostur paketa.** `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, prazan
`index.ts`, jedan test dima. Prihvatanje: `npm install && npm run typecheck && npm test` prolazi.

**Korak 1. Novac, količina, vreme.** Parsiranje decimalnog stringa u pare i nazad; množenje
količina × cena sa zaokruživanjem half-up na paru (celobrojno, bez float-a); `vreme.ts`: ISO zapis
u zoni `Europe/Belgrade` sa eksplicitnim pomakom (preko `Intl`, bez biblioteke).
Testovi: primeri PU iz PR 10 (5,1 → 5,10; 10,267 → 10,27; 20,143 → 20,14; 0,123 × 9,90 → 1,22);
negativni i nulti iznosi; prekoračenje sigurnog celog broja baca grešku; pomak +01:00 zimi i +02:00 leti.

**Korak 2. Tipovi domena i provera podešavanja.** Sve iz odeljka 4; `proveriPodesavanje(mesta,
pravila, resenjePU)`: jedinstveni id-jevi, pravilo pokazuje na postojeće mesto, poslednje pravilo je
„sve prazno → za_pregled“, `l-pfr` odbijen sa `LPFR_USKORO`, `produkcija` bez rešenja PU označena kao
zaključana. Testovi za svaku od tih grešaka.

**Korak 3. Mapiranje poreskih oznaka i plaćanja.** `mapirajOznaku(pimOznaka, tabelaPimuPU, stope,
datum)`: stavka bez oznake ili oznaka koje nema u važećim stopama PFR-a na taj datum → razlog
`stavka_bez_stope`, nikad podrazumevana vrednost. `mapirajPlacanja(placanja, tabela, rezim)`:
naziv (trim, bez razlike velikih slova) → `VrstaPlacanja`; režim `standardni | ugostiteljstvo`
(kartica, ček i instant idu kao gotovina, CN 1.3, `TODO(pravno)`); nepoznat naziv → `nepoznato_placanje`,
**nikad** `Other`; gotovina = dato − kusur. Testovi: mešane stope (S20 + S10 + E), nepoznata
oznaka, istekla stopa, nepoznato plaćanje, podeljeno plaćanje, kusur, režim ugostiteljstvo.

**Korak 4. Rutiranje.** `izaberiFiskalnoMesto(ulaz, pravila, mesta, lanac?)`: odozgo nadole, prvo
pravilo koje odgovara i čiji je `vaziOd <= vremeOdluke`; prazno polje = bilo koje. Ako porudžbina
ima avansni lanac, **uvek** mesto lanca, bez obzira na pravila (ako to mesto više ne postoji → za
pregled). Rezultat: mesto + štampa, ili razlog `nema_pravila` / `mesto_zakljucano`. Testovi:
redosled (prvo pobeđuje), džoker polja, `vaziOd` pre i posle promene, poslednji red, avans i
konačni na istom mestu i posle promene pravila.

**Korak 5. Sastavljanje računa.** `sastaviRacun(zahtev, mesto, stope, tabele)` → TaxCore-neutralan
`PripremljenRacun` ili lista razloga za pregled. Stavke: ukupno = količina × cena (korak 1);
popust na računu se raspoređuje po stavkama srazmerno, metodom najvećeg ostatka, determinisano (redosled
stavki), zbir tačno jednak popustu, nijedna stavka ispod nule; ako posle popusta jedinična cena nije
tačna u parama, stavka se deli na dve (n−1 i 1 komad); ako ni to ne ide (razlomljena količina) →
`neslaganje_iznosa`. Zbirovi i porez po oznaci; `provera-iznosa.ts`: zbir stavki = `ocekivaniIznos`
i zbir plaćanja = ukupno, **do pare**, inače se ne izdaje. `kupac.ts`: format `šifra:broj` po šifarniku
(`10` PIB, `11` JMBG, `12` PIB:JBKJS, `20` LK, `30` pasoš; pun spisak `TODO(pravno)`),
`buyerCostCenterId` samo uz `buyerId`. Okruženje `proba` → `Training`. Testovi: popust 10,00 na tri
stavke sa ostatkom, popust veći od zbira, mešani PDV sa popustom, podela stavke, neslaganje do jedne pare.

**Korak 6. Veza sa PFR-om.** Ovde nastaju portovi `HttpPort`, `SecretStore`, `Logger`.
- `PfrConnector`: `status()`, `attention()`, `pin(pin)`, `createInvoice(telo, requestId)`,
  `getInvoice(requestId)`. Vraća tipove našeg domena, ne sirov JSON.
- `taxcore-polja.ts` je **jedino** mesto sa putanjama, zaglavljima i nazivima polja TaxCore API v3, i
  pretvaranjem para u decimalni oblik. Iz PR/AK znamo: `/api/v3/status`, `/api/v3/attention`,
  `/api/v3/pin`, `GET /api/v3/invoices/{requestId}`, zaglavlje `RequestId` (najviše 32 znaka),
  `invoiceType`, `transactionType`, `payments[]` (0–6), `buyerId`, `buyerCostCenterId`,
  `referentDocumentNumber`, `referentDocumentDT`, `journal`, `verificationUrl`, `sdcDateTime`.
  Sve ostalo (putanja za izdavanje računa, nazivi polja stavki, poreskih stopa u statusu, broja i
  brojača u odgovoru, PAK zaglavlje, vreme ESIR-a, kasir) piši po svom znanju o TaxCore v3, ali **svako
  takvo polje** označi `TODO(sandbox)`. Ispravka naziva mora biti izmena u jednom redu ovog fajla.
- `request-id.ts`: jedna funkcija, podrazumevano samo cifre, najviše 32 znaka, izvedena determinisano
  iz ključa (isti ključ → isti RequestId). `TODO(sandbox)`: broj ili 32 hex (AK „Zamke“).
- `VpfrConnector`: koristi `HttpPort.posalji({ metod, url, zaglavlja, telo, tls: { pfx, lozinka },
  timeoutMs })`; `pfx`/lozinku/PAK uzima iz `SecretStore` po `sertifikatRef` za svaki poziv; URL iz
  `mesto.vpfrUrl`. Tajne se nikad ne loguju i ne upisuju u zapis ili dnevnik.
- `klasifikacija.ts`: ishod poziva → `IZDAT` | `ODBIJEN` (400/422 validacija; bez ponavljanja) |
  `SERTIFIKAT` (TLS greška, 401/403 → `sertifikat_istekao`) | `NIJE_POSLATO` (greška pre slanja:
  DNS, odbijena veza) | `PRIVREMENO` (409, 429, 503) | `ISHOD_NEPOZNAT` (timeout ili prekid posle
  slanja, ostali 5xx, neispravan odgovor). Greške `HttpPort`-a nose `faza: 'pre_slanja' | 'posle_slanja'`.
  `NIJE_POSLATO` i `PRIVREMENO` vode u `NOT_FISCALIZED` (sme ponovo, isti RequestId).
- `LpfrConnector`: svaka metoda baca grešku `LPFR_USKORO`. `TODO(e-most)`: agent i PIN, faza 3.
Testovi (lažni `HttpPort` sa unapred zadatim odgovorima, bez mreže): tela zahteva po vrsti računa
(snimci), parsiranje odgovora sa CRLF žurnalom netaknutim, svaki red klasifikacije, RequestId ≤ 32 i
stabilan, lozinka/PAK (prepoznatljiv lažni string) se ne pojavljuju ni u jednom logu ni zapisu.

**Korak 7. `FiscalProvider`, `TaxCoreProvider` i `FiscalService` (srce).**
- `FiscalProvider` (PR 2): `izdaj`, `proveri(requestId)`, `proveriVezu`. `TaxCoreProvider` = sastavljanje
  (korak 5) + `PfrConnector` izabran po `mesto.pfr`. Ostatak ne zna koji je konektor aktivan.
- Novi portovi: `Skladiste` (zapisi, lanci, stope, dnevnik; `rezervisiKljuc(kljuc, hesTela)`
  atomično), `Outbox`, `Clock`, `CertificateReader` (JID, ime, važi do, V-PFR URL iz OID
  `1.3.6.1.4.1.49952.X.Y.7`). Memorijske verzije svih portova u `src/memorija/`.
- Tok `izdaj`: rezerviši ključ **pre** PFR-a (isti ključ i isto telo → vrati postojeći zapis, bez
  novog poziva; isti ključ i drugo telo → `KLJUC_DRUGO_TELO`) → rutiranje → provere mesta (zaključano,
  sertifikat istekao po `Clock`) → sastavljanje → zapis `RECEIVED` → `SUBMITTING` → poziv → stanje po
  klasifikaciji → provera do pare posle izdavanja (iznos iz PFR-a = naš; razlika → zapis ostaje
  izdat, uz razlog `neslaganje_iznosa`) → događaj u outbox. Svaki prelaz stanja ide kroz `stanja.ts`
  (tabela dozvoljenih prelaza; nedozvoljen prelaz baca grešku) i upisuje `ZapisToka`.
- `obradiNaCekanju()`: ponavlja samo `NOT_FISCALIZED`, eksponencijalno odlaganje po `Clock`.
- `OUTCOME_UNKNOWN` se **nikad** ne šalje ponovo sam: ide u `RECONCILING` i `za_pregled`
  (`ishod_nepoznat`). `proveriKodPU(kljuc)` zove `getInvoice(requestId)`: nađen → `FISCALIZED` sa
  podacima iz PFR-a; sigurno ne postoji → `NOT_FISCALIZED` (tek tada sme novo slanje, sa istim
  RequestId); nejasno → ostaje. `TODO(sandbox)`: kako PFR javlja „ne postoji“.
- Outbox događaji (PR 2a): `racun.fiskalizovan`, `refundacija.izvrsena`, `storno.izvrsen`,
  `racun.greska`, ključ = PFR broj + vrsta događaja; stavke, količine, lokacija, PFR broj i polje
  `razduziZalihe` iz `zalihe.ts` (POS + magacin Shopify → ne; izdao Minimax → ne, Minimax razdužuje sam;
  obuka i predračun → ne; ostalo → da).
- `proveriVezu(mesto)`: `status` (+ `attention` za L-PFR), keš stopa sa datumom, „važi do“ sertifikata.
Testovi: isti ključ dva puta, i deset istovremeno (`Promise.all`) → jedan poziv PFR-a, isti rezultat;
isti ključ drugo telo → greška; timeout posle slanja → `ishod_nepoznat`, bez drugog poziva; `proveriKodPU`
nađen / ne postoji; 503 pa uspeh; 422 → odbijen bez ponavljanja; istekao sertifikat → za pregled bez
poziva; sve grane pravila protiv duplog skidanja zaliha.

**Korak 8. Refundacija, kopija, storno.** `refundiraj(pfrBroj, { stavke?, kupac, kljuc })`: `buyerId`
obavezan (`REFUNDACIJA_BEZ_KUPCA`); količine po stavci ≤ original − već refundirano
(`KOLICINA_PREKO_ORIGINALA`); `referentDocumentNumber/DT` iz originala; isto fiskalno mesto kao
original; kod gotovine automatski i Kopija Refundacije sa oznakom za liniju potpisa. `kopija`: `Copy`,
ista transakcija, referenca na original. `storno`: puna refundacija sa PIB-om prodavca kao kupcem i
obaveznim razlogom (`TODO(pravno)`). Original koji je izdao Minimax → `IZDAO_MINIMAX`.
Testovi: refundacija bez kupca pada, sastavljanje refundacije bez reference pada (`BEZ_REFERENCE`), dve delimične pa treća preko originala
pada, kopija nosi referencu, gotovina daje dva dokumenta, storno bez razloga pada, isti ključ ne pravi drugu refundaciju.

**Korak 9. Avansni lanac i uvoz.** `otvoriAvans` (Advance Sale; jedan red „Avans“ po poreskoj oznaci,
nazivi `TODO(e-most)`; specifikacija po oznaci obavezna kad ima više oznaka), `dodajUplatu`,
refundacija avansa, `zatvoriAvans({ stavke, poslednji, kljuc })`: **prvo** Advance Refund, **pa**
Normal Sale sa referencom (na koji dokument referiše, i kako se uplaćen avans vidi u plaćanjima
konačnog: `TODO(sandbox)`, `TODO(pravno)`). Vraća niz [refundacija, konačni]. „Atomično“ znači:
refundacija odbijena ili `ishod_nepoznat` → konačni se **ne šalje**, lanac nepromenjen; refundacija
uspela, konačni ne → lanac pamti korak, razlog `konacni_nije_izdat_posle_refundacije`, ponovni poziv
istim ključem nastavlja **samo** konačni (podključevi `kljuc:refundacija`, `kljuc:konacni`).
`poslednji` zatvara tačan ostatak po oznaci; ne poklapa se → `avans_ne_odgovara_konacnom`. Stanje
lanca se računa iz dokumenata (otvoren / delimicno_zatvoren / zatvoren). Validacije PR 4: zbir
plaćanja manji od iznosa, zbir nula, specifikacija ≠ oznake stavki, avans već zatvoren, avans već ceo
uplaćen. `uveziAvans` (CN 4.3): PFR broj poslednjeg avansa, vreme, lokacija, kasir, kupac, plaćanja,
specifikacija po oznaci; zbir plaćanja = zbir specifikacije, inače se ne čuva; `uvezen = true`;
brisanje samo dok lanac nema drugih računa. `TODO(sandbox)`: prihvata li PFR referencu na račun drugog ESIR-a.
Testovi: tok uplata → delimično → zatvoren; refundacija odbijena → nema konačnog; konačni pao →
ponovni poziv ne pravi drugu refundaciju; uvoz sa razlikom od jedne pare odbijen; brisanje uvezenog sa računima odbijeno.

**Korak 10. Minimax kao port i pretraga žurnala.** `MinimaxPort` (izdaj, proveri; e-most ga pravi oko
postojećeg koda **bez promene ponašanja**, `TODO(e-most)`) i tanak `MinimaxProvider` koji vraća isti
`ZapisRacuna`; `FiscalService` ga koristi kad rutiranje izabere mesto `sistem: 'minimax'`. `Skladiste.pretrazi(filter)` sa filterima iz CN 2 (period, prodavnica, fiskalno
mesto, kanal, lokacija, kasir, vrsta, transakcija, plaćanje, status, potpis, iznos od–do, tekst) i
čista funkcija zbira (broj, promet, refundacije); `stanjeFiskalizacije()` za karticu CN 7 (čeka
izdavanje, za pregled, sertifikat ističe za N dana). Testovi sa lažnim `MinimaxPort`-om i memorijskim skladištem.

**Korak 11. Završetak.** `index.ts` samo sa javnim API-jem (odeljak 3); `README.md` paketa (do 60
redova: svrha, portovi, testovi, spisak `TODO(` oznaka po vrsti iz `grep -rn "TODO(" src`); `npm run
build` prolazi; nema `any` bez komentara ni `console.*` u `src`.

## 6. Pravila rada

- Komit posle svakog koraka, poruka na srpskom („Jezgro: rutiranje po pravilima“), i push:
  `git push -u origin claude/bold-mendel-hc3f4r`. Bez PR-a, bez drugih grana. Svaka poruka komita
  završava se redovima:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01CLYtWebq8hdPJjYidmuC9u`
- Osim tih obaveznih redova, nigde u kodu, testovima i komitima nema naziva modela ni alata.
- Bez tajni (u testovima samo `'LAZNA-LOZINKA-TEST'` i nekoliko bajtova kao PFX) i bez mreže u
  testovima: HTTP samo kroz lažni `HttpPort`, vreme samo kroz `Clock`.
- Oznake: `TODO(sandbox)` (proveriti na sandbox V-PFR-u), `TODO(pravno)` (knjigovođa/PU),
  `TODO(e-most)` (odluka ili kod pri prenosu). Uvek tim oblikom, da `grep` nađe sve.
- Ne izmišljaj poslovna pravila: ako PR/CN ne kažu, izaberi najbezbedniju opciju (ne izdaj, za
  pregled) i označi je. Posle svakog koraka kratko: urađeno, nije urađeno, rizici.

## 7. Predaja e-mostu

- **Prenosi se:** `jezgro/src` i `jezgro/test` u modul Računi (`tsconfig` e-mosta: NodeNext i `.js` uvozi, `TODO(e-most)`).
- **E-most implementira portove:** `Skladiste` (baza, jedinstven ključ i zaključavanje za
  `rezervisiKljuc`, dnevnik samo za dodavanje), `Outbox` (postojeći red poslova, HMAC webhook-ovi),
  `HttpPort` sa mTLS (`.p12/.pfx` + lozinka, timeout, `faza`), `SecretStore` (`[KMS/Vault]`),
  `CertificateReader`, `Clock`, `Logger`.
- **E-most dodaje:** adaptere Shopify porudžbina / POS / povrat → `ZahtevZaRacun` (PR 6), `MinimaxPort`
  oko postojećeg koda Računa, podešavanja sa četiri oka (mesta, pravila, tabele), ekrane po svom
  dizajnu (CN 1–10), POS UI extension i štampu (sledeća faza).
- **Pre puštanja:** sva `TODO(sandbox)` na sandbox V-PFR-u, sva `TODO(pravno)` kod knjigovođe.
