# Prompt za razvoj: sopstveni fiskalni modul (ESIR jezgro) u e-most › Računi

> Kako se koristi: ceo ovaj fajl se daje AI agentu (npr. Claude Code) ili razvojnom timu kao početni zadatak.
> Delove u `[ZAGRADAMA]` popunite pre slanja. U folder `docs/` stavite zvaničnu dokumentaciju
> (TaxCore „POS-to-SDC protocol“, „Create Invoice“, ESIR upitnik za samoprocenu, ručni testovi ESIR-a)
> i OpenAPI izabranog dobavljača, da agent radi iz izvora, a ne iz pamćenja.
> Uz prompt priložite i `ANALIZA-konkurencije.md` (dizajn koji preuzimamo i poznate zamke) i iz e-mosta
> `docs/plan/PLAN.md` (2.3c, 2.3g, 2.4b, 2.4c), `docs/plan/TAX-ARCHITECTURE.md` i `docs/plan/PROBE-PRE-PRENOSA-2026-12-08.md`.

---

## 1. Uloga i cilj

Ti si senior backend inženjer sa iskustvom u fiskalizaciji u Srbiji (TaxCore/SUF, ESIR, V-PFR, L-PFR).
Gradiš **samo fiskalno jezgro** unutar postojećeg modula **Računi** aplikacije **e-most**
(javna Shopify aplikacija, izdavač NOVV Analytics LLC). Modul Računi danas radi i izdaje
fiskalne račune **preko Minimax API-ja**; taj put ostaje. Tvoj zadatak je da dodaš **naš fiskalni put**,
koji klijent bira kad ne želi vezu sa Minimax-om ili mu treba termalni račun.
Klasifikacija ESIR-a je **Napredni** (sve vrste računa, uključujući Avans), a modul se isporučuje
klijentima e-mosta (prenosivo odobrenje PU). Artikli (PIM), zalihe (Minimax ili Shopify) i
knjigovodstvo nisu deo ovog zadatka; sa njima se razgovara isključivo kroz postojeće ugovore e-mosta.

Cilj: svaki dokument koji modul Računi danas izdaje preko Minimax-a (avans na uplatu, konačni na
slanje, storno, račun za transport povrata) i svaka prodaja i povraćaj u Shopify POS-u može da se
izda i preko našeg ESIR-a: ispravno, bez duplikata i bez gubitka, sa A4 **i** termalnim računom.

## 2. Ključna arhitektonska odluka: adapter za „fiskalno jezgro“

**Odluka (12. 12. 2026):** gradimo **Napredni** ESIR sa **prenosivim** odobrenjem PU. Internet prodaja
ide preko **V-PFR-a** (sertifikat u fajlu, bez ikakve kartice). Preporučeni štampač je Epson TM-m30III.

**Vlasnik ne želi čitač kartica ni rukovanje karticama.** Bezbednosni element za L-PFR je uvek pametna
kartica (za V-PFR je fajl), pa za radnju važi:
- Preporuka: **hardverski L-PFR uređaj** sa karticom ugrađenom jednom pri postavljanju (servis
  dobavljača), uključen u mrežu; niko u radnji ne dira karticu. PIN posle restarta šalje naš agent
  automatski (`/api/v3/pin`, PIN šifrovan u e-mostu), nikad ga ne kuca radnik. Komunikacija je po
  standardnom TaxCore protokolu, pa radi sa svakim odobrenim L-PFR-om.
- **Shopify POS Hub ne rešava L-PFR**: podržava samo navedene uređaje (štampače računa, čitače
  platnih kartica Tap & Chip / WisePad 3, skenere, tastature), a iPad ne može da pokreće L-PFR niti
  drajver čitača pametne kartice. Hub koristimo samo za Epson štampač preko USB-a.
- Raspored u radnji bez računara: uz ruter stoje hardverski L-PFR (mrežni uređaj) i naš agent na
  malom uređaju (npr. Raspberry Pi), oba podešava naš servis jednom. `TODO(proba)`: da li POS UI
  extension sme direktno da zove L-PFR u lokalnoj mreži (tada agent nije potreban); dok se ne dokaže,
  ide preko agenta.
- Ako ni to nije prihvatljivo: radnja samo preko V-PFR-a, uz pravni rizik (prema PU i dobavljačima,
  Zakon o fiskalizaciji čl. 6 st. 4 traži L-PFR u poslovnom prostoru). `TODO(pravno)`: odluka uz
  knjigovođu ili advokata pre puštanja. Kod u oba slučaja ostaje isti; razlika je samo podešavanje
  `fiskalizacija.pfr` po lokaciji.

**Suština zadatka je jedno podešavanje klijenta: ko fiskalizuje, Minimax ili naš fiskalni modul.**
To je odvojeno od pitanja **gde se vodi** knjigovodstvo i magacin. Naš modul radi **samo
fiskalizaciju**; Minimax (ili Shopify za magacin) i dalje vodi sve ostalo. Glavni ciljni slučaj:

| Kombinacija | Fiskalizuje | Vodi knjige | Vodi magacin |
|---|---|---|---|
| A: današnje stanje | Minimax (ESIR Minimax-a, V-PFR) | Minimax | Minimax ili Shopify |
| **B: cilj** | **naš modul (L-PFR u radnji, V-PFR za internet)** | **Minimax** | Minimax ili Shopify |
| C: bez Minimax-a | naš modul | izvoz za knjigovođu | Shopify |

U kombinaciji B e-most posle fiskalizacije šalje u Minimax **već fiskalizovan** dokument (sa našim
PFR brojem i vremenom), samo radi knjiženja i razduženja skladišta. Minimax ga **ne sme ponovo
fiskalizovati**. Ovo je najveća otvorena tačka i proverava se pre gradnje (`TODO(Seyfor)`), dve opcije:
1. **po računu**: izdat račun u Minimax-u na **nefiskalnoj numeraciji**, sa PFR brojem u napomeni i
   skladištem na redu; knjiži prihod i razdužuje magacin kao danas;
2. **dnevno**: zbir dana po stopi i načinu plaćanja (presek stanja) kao temeljnica, plus izlaz robe
   po artiklima iz e-mosta.
Knjigovođa bira opciju; ugovor ka Minimax-u ide kroz postojeći Minimax klijent e-mosta.

Podešavanje u e-mostu, Računi › Fiskalizacija (četiri oka, verzija podešavanja, upis u dnevnik):

| Polje | Vrednosti | Napomena |
|---|---|---|
| `fiskalizacija.mesta[]` | lista fiskalnih mesta | svako: `sistem` (`minimax` \| `emost`), firma / Minimax nalog i organizacija, poslovni prostor i uređaj ili Minimax blagajna, `pfr` (`v-pfr` \| `l-pfr`, samo `emost`), okruženje, bezbednosni element. Više firmi, prodavnica, lokacija i blagajni (odluka vlasnika 13. 12. 2026.) |
| `fiskalizacija.pravila[]` | uređena lista | (prodavnica, kanal, lokacija, vrsta računa) → fiskalno mesto, štampa, važi od; prvo pravilo koje odgovara; poslednje „sve ostalo → Za pregled“. Avans i konačni iste porudžbine uvek na istom mestu |
| `fiskalizacija.bezbednosniElement` (samo za `emost`) | sertifikat (PFX + lozinka + PAC) za V-PFR, ili adresa lokalnog agenta i PIN za L-PFR | šifrovano, nikad se ne prikazuje posle upisa |
| `vodjenje.knjige` | `minimax` \| `izvoz` | nezavisno od izdavaoca; uz `minimax` važi kombinacija B |
| `vodjenje.magacin` | `minimax` \| `shopify` | postojeće podešavanje e-mosta (2a) |
| `fiskalizacija.okruzenje` | `proba` \| `produkcija` | proba = sandbox PU i vrsta računa Obuka; nema zajedničkog brojača |
| `fiskalizacija.stampa` | `a4` \| `termalno-80` \| `termalno-58` (po lokaciji) | termalno samo uz `emost` (dok se ne potvrdi štampa Minimax žurnala, vidi 2b) |

Pravila podešavanja:
- „Proveri vezu“ pre čuvanja: za `minimax` postojeća provera; za `emost` poziv `/api/v3/status`
  (i `/api/v3/attention` za L-PFR), prikaz poreskih stopa i datuma isteka sertifikata.
- Promena izdavaoca važi za porudžbine plaćene posle promene; otvoreni avansi se zatvaraju kod
  izdavaoca koji ih je izdao (2b).
- Izbor `emost` je onemogućen dok rešenje PU za naš ESIR nije upisano (broj rešenja, IB ESIR-a);
  do tada je dostupan samo u okruženju `proba`.

U kodu to je interfejs `FiscalProvider`, izabran ovim podešavanjem. Implementacije:

1. **`MinimaxProvider`**: postojeći kod modula Računi, izvučen iza interfejsa **bez promene ponašanja**.
   Izdaje u Minimax-u; Minimax fiskalizuje (ESIR preko V-PFR-a), vraća PDF (A4) sa QR-om i linkom.
   Postojeći testovi Računa moraju ostati zeleni posle refaktora; to je prvi kriterijum prihvatanja.
2. **`TaxCoreProvider`**: naš ESIR, direktno V-PFR i L-PFR (TaxCore API v3). Koristi se tek kad
   dobijemo rešenje PU. Unutar njega veza sa PFR-om je poseban interfejs **`PfrConnector`**
   (`status`, `attention`, `pin`, `createInvoice`, `getInvoice`), sa dve implementacije:
   - `VpfrConnector` (**gradi se prvi**, faza 2): HTTPS, mTLS sertifikat + PAC, adrese iz sertifikata;
   - `LpfrConnector` (**faza 3**): isti zahtevi, preko agenta / fiskalne kutije (7a), PIN.
   Ostatak ESIR-a (računi, avansni lanac, žurnal, štampa) ne zna koji je konektor aktivan.
   U podešavanju je `l-pfr` od početka vidljiv izbor, ali zaključan sa oznakom „uskoro“ dok faza 3
   ne prođe proveru; promena je samo izbor konektora po lokaciji, bez izmene koda.
3. **`VendorEsirProvider`** (opciono, nije izbor u podešavanju klijenta): API već odobrenog ESIR-a
   (`[DOBAVLJAČ, npr. Otkucaj / Tezga Enterprise / Teron]`), samo ako zatreba most do rešenja PU.

Ostatak modula (tok porudžbine, „Za pregled“, Tok, `fiskal.racuni`, racun-posta, štampa, izveštaji)
ne sme da zavisi od toga koji provajder je aktivan.

```
Shopify porudžbina (uplata, slanje, povrat) ─┐                                   ┌─> Minimax API (danas; A4 PDF)
Shopify POS (UI extension, posle naplate) ───┼─> e-most › Računi ─> FiscalProvider ─┼─> V-PFR (HTTPS, mTLS+PAC)
Ručno iz e-mosta (A4 račun) ─────────────────┘      │      ▲                       └─> L-PFR (LAN, lokalni agent)
                                                    │      │ artikli i oznaka PDV iz PIM-a (pdv_stopa)
                                                    ▼      │
                     fiskal.racuni (metapolje) · racun-posta (e-poruka) · štampa A4/termalno
                     zalihe: Minimax ILI Shopify (po podešavanju) · knjiženje: Minimax ili izvoz
```

## 2b. Šta Minimax danas radi „usput“, a naš put mora da uradi sam

Kad Minimax izda račun, uz fiskalizaciju se dešava još nekoliko stvari. Bez Minimax-a svaka od njih
postaje izričit korak sa sopstvenim stanjem, ponavljanjem i testom:

| Danas (Minimax) | Naš put (`TaxCoreProvider`) |
|---|---|
| Minimax ESIR (IB 1701) radi samo preko V-PFR-a, „isključivo za online (WEB) prodaju“, L-PFR nije podržan | naš ESIR radi i sa L-PFR-om, pa je jedini izbor za salon (poslovni prostor) |
| Fiskalizacija, PDF A4 sa QR-om i PURS linkom | `journal`, `verificationUrl`, QR iz PFR odgovora; mi pravimo A4 PDF **i** termalni HTML/PNG |
| Konačni račun „u pozadini“ refundira avans | dva poziva PFR-a: Avans Refundacija pa Promet Prodaja sa `referentDocumentNumber`; ako refundacija ne prođe, konačni se ne izdaje |
| Izdavanje računa razdužuje skladište (`minimax.salesWarehouses`, skladište po lokaciji i kanalu web/pos) | e-most posle fiskalizacije šalje **poseban** izlaz zaliha: Minimax dokument bez fiskalizacije ako magacin vodi Minimax, ili Shopify inventory; pravilo protiv duplog skidanja iz 2a važi i dalje |
| Knjiženje prihoda, POPDV 3.9 na avansu, SEF zbirno | kombinacija B iz odeljka 2: e-most upisuje **već fiskalizovan** račun u Minimax (po računu na nefiskalnoj numeraciji ili dnevno), `TODO(Seyfor)`; bez Minimax-a: izvoz za knjigovođu (`[CSV/XML]`) `TODO(pravno)` |
| Režim obuke je kvačica na numeraciji, API ga ne vidi | vrsta računa `Training` u svakom zahtevu; sandbox V-PFR je posebno okruženje; nikad zajednički brojač probe i prave prodaje |
| Numeracija ecom-mm / FSR (šifra se ne menja) | broj računa daje PFR (`JID-JID-brojač`); naš broj dokumenta (`FSR-01RS010703-…`) živi u e-mostu i Shopify-u, ne u žurnalu |
| Firme: račun sa PIB-om, SEF | `buyerId 10:PIB`; e-faktura na SEF ostaje kroz Minimax ili poseban SEF modul, `TODO(pravno)` |

Pravila prelaza:
- Podrazumevano dokument zatvara **isti provajder koji ga je otvorio**. Za prelaz napravi i
  **uvoz avansa iz prethodnog sistema** (uzor: Badi, „Ručno dodavanje avansa“): PFR broj poslednjeg
  avansa, datum, prodajno mesto, kupac, plaćanja i specifikacija po poreskoj oznaci (zbir plaćanja =
  zbir specifikacije), pa se taj avans zatvara našim ESIR-om. Pre puštanja potvrdi u sandbox-u da
  PFR prihvata referencu na račun drugog ESIR-a istog PIB-a.
- Promena provajdera za prodavnicu važi samo za porudžbine plaćene posle promene.
- `fiskal.racuni` i racun-posta se ne menjaju: svaki provajder upisuje isti oblik zapisa
  (provajder, vrsta, transakcija, PFR broj, brojač, `sdcDateTime`, iznos, `verificationUrl`, žurnal
  **bez izmene i bez preslovljavanja**, veza na PDF i na termalni prikaz).

Brz dobitak koji treba proveriti pre gradnje: smemo li **žurnal koji vrati Minimax** odštampati na
termalnom štampaču kao račun kupcu (Shopify POS Printing API)? Ako PU/Minimax kažu da, termalni
račun dobijamo i bez sopstvenog ESIR-a. `TODO(pravno)`: pitati PU i podršku Minimax-a.

## 2a. Integracija preko e-mosta

- **Artikli dolaze iz PIM-a preko e-mosta**: naziv, jedinica mere, GTIN, oznaka PDV, šifra (SKU).
  PIM nosi stopu na kategoriji i proizvodu sa izvorom (plan e-mosta 2.4b; ključ u paketu
  `proizvodi[].atributi.pdv_stopa`; oznake `S20, S10, Z, E, OE`; za `Z` i `E` i osnov oslobođenja).
  Stavka bez stope se odbija i ide u „Za pregled“, nikad podrazumevana vrednost.
  Naš provajder preslikava PIM oznaku u poresku oznaku PFR-a (čitanu iz `/api/v3/status`), kao što
  `MinimaxProvider` danas preslikava u stopu Minimax-a.
- **Postojeći tokovi Računa se zadržavaju** (izvor: plan e-mosta i dnevnik izmena): avans na uplatu
  (jedan red „Avans“ po stopi, nazivi `10: Аванс (Ђ)` 20 %, `11: Аванс (Е)` 10 %, `12: Аванс (Г)`,
  `13: Аванс (А)`, broj porudžbine u redu ispod); konačni kad je porudžbina poslata (opciono po paketu,
  poslednji paket zatvara tačan ostatak avansa po stopi); povraćaj pre konačnog vraća avans; povrat
  robe posle konačnog: storno celog konačnog i nov račun samo za transport; delimičan povrat, drugi
  avans i delimičan povraćaj avansa idu u „Za pregled“ dok se ne potvrde. Iznosi u celim parama,
  provera do pare pre i posle izdavanja; neslaganje se ne izdaje. Broj porudžbine ide u napomenu
  svakog dokumenta. Pre svake radnje proveri da li je dokument već izdat („Proveri“ povezuje postojeći).
- Redosled kod povraćaja (odluka vlasnika): storno kupcu na potpis, pa izdavanje, pa povrat novca.
- **Skidanje stanja**: posle uspešne fiskalizacije modul šalje događaj na e-most
  (`racun.fiskalizovan`, `refundacija.izvrsena`, `storno.izvrsen`) sa stavkama, količinama, lokacijom
  i PFR brojem. E-most, po podešavanju klijenta (`magacin = minimax | shopify`), skida ili vraća stanje.
- **Pravilo protiv duplog skidanja:** prodaja iz Shopify POS-a već umanjuje zalihe u Shopify-u.
  Ako klijent vodi magacin u Shopify-u, za POS prodaju se stanje NE skida ponovo; skida se samo za
  račune izdate van Shopify-a (npr. A4 račun iz modula Računi). Ako magacin vodi Minimax, skida se
  za sve račune. Ovo pravilo mora biti eksplicitno pokriveno testovima.
- Događaji ka e-mostu idu kroz outbox, sa idempotentnim ključem (PFR broj + vrsta događaja).
  Stanje se menja samo po fiskalizovanom dokumentu, nikad po predračunu ili obuci.

## 3. Tehnološki okvir

- Kod ide u postojeći repozitorijum e-mosta (`novv-dev/e-most`), u modul Računi; **nije novi servis**.
  Isti jezik, baza, red poslova, testovi (TypeScript, `tsc`, vitest) i pravila e-mosta: podešavanja sa
  četiri oka, šifrovani pristupni podaci, dnevnik bez izmena, „Za pregled“ za sve što nije sigurno.
- Shopify: POS UI extension se dodaje u postojeću aplikaciju eMost (Preact, API `[2026-10]`).
- **L-PFR ne gradimo.** Klijent koristi odobren softverski L-PFR (npr. Badi/StoreBuddy L-PFR,
  rešenje 000-092-00-00181/2022-0000, radi uz bilo koji odobren ESIR, Windows/macOS/Linux/ARM i
  Raspberry Pi, 600 RSD mesečno) ili hardverski L-PFR, uz čitač pametnih kartica sa bezbednosnim
  elementom. Jedan bezbednosni element obradi najviše ~2 računa u sekundi.
- **Lokalni agent** (faza 3) je jedini novi program: mali servis na istom računaru kao L-PFR. Sam
  otvara **odlaznu** vezu ka e-mostu (WebSocket/HTTPS), prima zahteve i prosleđuje ih L-PFR-u na
  `localhost`. Shopify POS na iPad-u **ne sme** direktno da zove L-PFR preko `http://` u lokalnoj
  mreži: WebKit to ne radi pouzdano (Badi to izričito navodi za Safari; CORS i mešani sadržaj).
  Agent vraća jasnu grešku ako zahtev stane pre PFR-a, nikad ne ostaje bez odgovora.
- Ne uvodi nove zavisnosti bez obrazloženja u PR opisu.

## 4. Domenski model (obavezno)

- `FiscalDocument` je **nepromenljiv** kad dobije PFR broj. Ispravka ide samo kroz novi dokument
  (refundacija ili storno) sa pozivom na original.
- Vrste računa: `Normal | Proforma | Copy | Training | Advance`. Transakcije: `Sale | Refund`.
- Plaćanja: `Other=0, Cash=1, Card=2, Check=3, WireTransfer=4, Voucher=5, MobileMoney=6`;
  više plaćanja na jednom računu; iznos gotovine = ono što ostaje u kasi (bez kusura).
- `buyerId` po šifarniku PU (`10:PIB`, `11:JMBG`, `12:PIB:JBKJS`, `20:broj LK`, `30:pasoš stranca`...),
  `buyerCostCenterId` samo uz `buyerId`.
- `referentDocumentNumber` (format `JID-JID-brojač`) obavezan za Kopiju i Refundaciju i za Promet koji
  zatvara Avans; `referentDocumentDT` uz njega.
- Stavke: naziv (sa jedinicom mere), GTIN 8–14 (ako postoji), količina do 3 decimale, jedinična cena
  i ukupno posle popusta, poreske oznake. **Poreske oznake i stope se nikad ne zakucavaju**:
  čitaju se iz PFR-a (`/api/v3/status`) ili od dobavljača i keširaju sa datumom važenja.
- Stanja dokumenta: `RECEIVED → SUBMITTING → FISCALIZED | REJECTED | NOT_FISCALIZED | OUTCOME_UNKNOWN → RECONCILING`.
- Tokovi kao jedan poziv API-ja modula: `refund` (pun ili po stavkama, količine ograničene originalom),
  `void` (storno greškom izdatog računa: refundacija sa PIB-om prodavca kao kupcem), `copy`,
  `advance-case` (avans → dodatne uplate → `close`: Avans Refundacija pa Promet Prodaja; ako refundacija
  ne prođe, konačni račun se ne izdaje), automatska Kopija Refundacije sa linijom za potpis kod gotovine.
- **Oblik API-ja modula** (uzor: Badi API v2, radnje nad računom umesto sirovog TaxCore-a):
  `POST /fiscal/receipts` (prodaja, avans, predračun, obuka), `POST /fiscal/receipts/{pfr}/add-advance-payment`,
  `POST /fiscal/receipts/{pfr}/close-advance` (vraća **niz**: Avans Refundacija + Promet Prodaja),
  `POST /fiscal/receipts/{pfr}/refund` (`buyerId` obavezan, stavke i količine ograničene originalom),
  `POST /fiscal/receipts/{pfr}/copy`. Svaki zahtev: `receiptDelivery` (`thermal`, `a4`, `pdf`, `email`),
  `additionalText` (ispod fiskalnog dela), `posTime` za avans uplaćen ranijeg datuma (ESIR vreme =
  datum uplate, u vremenskoj zoni Srbije sa eksplicitnim pomakom).
- **Avansni lanac** kao entitet: prva uplata, dodatne uplate, refundacije, konačni; status
  `Otvoren | Delimično zatvoren | Zatvoren`; uplaćeno, zatvoreno, preostalo. Avans bez poznatog
  konačnog iznosa nosi `advanceSpecification` po poreskoj oznaci (obavezno kad ima više oznaka).
  Validacije kao posebne greške: zbir plaćanja manji od iznosa, zbir 0, specifikacija se ne poklapa
  sa oznakama stavki, avans već zatvoren, avans već ceo uplaćen.
- Popust na celom računu raspoređuje se po stavkama tačno do pare (e-most to već radi); ne
  primenjivati procenat na svaku stavku posebno, jer to pravi razliku u zbiru (Badi to navodi kao ograničenje).

## 5. Pouzdanost i idempotentnost

- Svaki zahtev nosi naš `externalId` (npr. Shopify order ID + vrsta dokumenta). Isti `externalId`
  nikada ne pravi drugi račun, ni kod istovremenih zahteva (unique constraint + zaključavanje).
- Ključ se rezerviše PRE poziva PFR-a. Isti ključ i isto telo → isti dokument (200);
  isti ključ i drugo telo → 409.
- Prema TaxCore-u šalji `RequestId` header (max 32 znaka). **Format proveri u sandbox-u**: jedan
  dobavljač prijavljuje da pravi V-PFR prihvata samo numerički RequestId. Kod timeout-a prvo
  `GET /api/v3/invoices/{requestId}`, pa tek onda ponovni pokušaj.
- Stanje `OUTCOME_UNKNOWN` (PFR je možda potpisao, mi nismo zabeležili) se **ne ponavlja automatski**;
  ide u `RECONCILING` i na ručnu proveru u admin ekranu.
- Retry samo za mrežne greške, 409, 429 i 503; nikad za greške validacije (422).
- Kad PFR nije dostupan: dokument se čuva, API vraća 202 sa `ok:false`, modul sam ponavlja i javlja
  webhook-om `racun.fiskalizovan` / `racun.greska`.
- Outbox obrazac za slanje ka PFR-u i za webhook-ove ka našim sistemima; retry sa eksponencijalnim
  odlaganjem; HMAC potpis webhook-ova.
- Kod V-PFR-a ne postoji rad bez interneta. U poslovnom prostoru zakon traži i L-PFR
  (Zakon o fiskalizaciji, čl. 6 st. 4), pa `TaxCoreProvider` mora podržati oba.
- Badi API nema ključ idempotentnosti (duplikat sprečava samo u svojoj kasi). Naš API ga **mora**
  imati na svakoj radnji, uključujući `add-advance-payment`, `close-advance` i `refund`.

## 6. Shopify integracija

Veza Shopify POS → fiskalni modul ide kroz **postojeću aplikaciju eMost** (ista aplikacija, dodaje se
POS UI extension, API `2026-10`; proveriti u `docs/` pre koda). Četiri dela, svaki sa svojom ulogom:

1. **Pozadina, `pos.app.ready.data`** (bez ekrana, radi dok je POS otvoren): sluša događaj
   `transactioncomplete` za **prodaju, povraćaj i zamenu** (`transactionType: Sale | Return | Exchange`)
   i odmah šalje e-mostu `orderId`, vrstu transakcije, `executedAt`, stavke, `paymentMethods`,
   lokaciju i radnika, uz `shopify.session.getSessionToken()`. Kasir ne dodiruje ništa.
   Ključ idempotentnosti: `orderId + transactionType + executedAt`. Ako je `orderId` još `undefined`
   (porudžbina se pravi), e-most čeka webhook. Pozadina **nema Printing API**; ona samo javlja.
2. **Ekran posle naplate, `pos.purchase.post.block.render`**: blok „Fiskalni račun“ pita e-most za
   rezultat po `orderId`. Kad stigne: **automatska štampa** (`shopify.printing.print` na Epson),
   prikaz PFR broja, a dugme „Štampaj ponovo“ ostaje. Kod greške: crven blok, „Pokušaj ponovo“, i
   zapis u „Za pregled“. `TODO(proba)`: da li POS posle povraćaja i zamene prikazuje isti ekran; ako ne,
   štampa ide kroz tačku 3.
3. **Detalji porudžbine, `pos.order-details.block.render`**: svi fiskalni računi porudžbine
   (prodaja, refundacija, kopija), ponovna štampa, kopija, i ručno „Izdaj refundaciju“ ako nedostaje.
4. **Webhook-ovi `orders/create` (izvor `pos`), `refunds/create`**: sigurnosna mreža. Ako za
   transakciju posle `[N]` sekundi nema računa (iPad izgubio vezu, POS zatvoren), e-most izdaje sam
   sa istim ključem; račun se štampa kroz tačku 3 ili šalje e-poštom.

- Aplikacija eMost na prodavnici mora imati `read_orders` i `write_orders` (metapolje računa) i ispravan
  URL aplikacije (danas na stofitapet-com otvara example.com i nema pristup porudžbinama): to je
  preduslov, prvi korak faze 1.
- Kod gotovine `paymentMethods` nosi iznos koji je kupac dao (može biti veći od računa); na
  fiskalnom računu gotovina je iznos umanjen za kusur.
- **Bez interneta nema fiskalnog računa** (ni V-PFR ni e-most nisu dostupni): u POS-u isključiti
  plaćanje van mreže, ili kasnije ići na fiskalnu kutiju u lokalnoj mreži (7a).
- Shopify hardver nabavljamo preko partnerskog pristupa (štampač, Hub, skener, fioka rade bez obzira
  na zemlju). Shopify čitači kartica (Tap & Chip, POS Terminal) naplaćuju samo uz Shopify Payments,
  koji za prodavnicu u Srbiji nije dostupan; `TODO(Shopify partner podrška)`: potvrditi. Do tada se
  kartica naplaćuje na POS terminalu banke, a u
  Shopify POS-u se beleži kao prilagođen način plaćanja (npr. „Kartica (banka)“). Tabela u podešavanju
  mapira naziv načina plaćanja u vrstu plaćanja na računu (`Card=2`, `Cash=1`, `WireTransfer=4`...);
  nepoznat naziv ide u „Za pregled“, nikad u `Other`.
- Mapiranje: poreska oznaka po proizvodu iz metafield-a `[fiscal.tax_label]`; GTIN iz barkoda;
  način plaćanja iz `transactions.gateway` po tabeli u konfiguraciji; kupac/ID iz metafield-a porudžbine.
- Povraćaj u POS-u → Promet Refundacija sa pozivom na original; kod gotovine traži ID kupca i
  izdaje Kopiju Refundacije sa linijom za potpis.
- Prikaz računa kasiru u modalu (PFR broj, QR, link) i **automatska štampa na Shopify POS štampaču**:
  extension na `pos.purchase.post.*` posle fiskalizacije poziva `shopify.printing.getPrinters()` i
  `shopify.printing.print(url, { printer })`; backend vraća račun kao **HTML ili sliku** širine
  58/80 mm (POS štampači ne primaju PDF). Ako štampač nije povezan: sistemski dijalog, slanje mejlom/SMS-om
  (link za proveru umesto QR-a) i ponovna štampa iz istorije računa.
- Shopify-jev sopstveni (nefiskalni) račun mora biti isključen ili jasno označen, da kupac ne dobije
  dva papira od kojih jedan nije fiskalni.
- Upiši PFR broj nazad u Shopify porudžbinu (metafield + note) radi praćenja.
- Pokrij i: zamenu robe (refundacija + nova prodaja), podeljeno plaćanje i poklon kartice,
  unos ID kupca/PIB-a na kasi, povraćaj u drugoj radnji, mapiranje
  `Shopify lokacija → poslovni prostor → bezbednosni element`.
- Online porudžbine već imaju tok (avans na uplatu, konačni na slanje, vidi 2a); naš provajder ga
  preuzima bez promene pravila. Konačni račun se štampa i stavlja u paket uz otpremnicu (A4 ili
  termalno, po podešavanju magacina) i šalje e-poštom kroz racun-posta.
- POS prodaja u radnji je Promet Prodaja u trenutku naplate (ne avans), sa skladištem lokacije.

## 7. Izgled računa (kad štampamo sami)

Između linija „FISKALNI RAČUN“ i „KRAJ FISKALNOG RAČUNA“ ide tačno ono što vrati PFR (`journal`),
bez izmena (pazi: stiže sa CRLF). QR ide između poslednje `====` linije i „KRAJ FISKALNOG RAČUNA“;
ništa naše ispod završne linije osim reklamnog polja. QR kod 40–50 mm. „OVO NIJE FISKALNI RAČUN“ duplo većim fontom na Kopiji, Predračunu i Obuci.
ESIR broj u formatu `IB/verzija`. Formati:
- **Termalni (58 mm i 80 mm)**: HTML/slika za Shopify POS štampač (Printing API), isti šablon i za druge termalne štampače.
- **A4**: PDF iz modula Računi (za B2B, avanse, račune sa ID kupca), sa istim fiskalnim delom i QR kodom.

### Podržani štampači (matrica)

| Štampač | Kako štampamo | Napomena |
|---|---|---|
| **Epson TM-m30III / TM-m30II / T20 / T88** (preporuka, Shopify ga prodaje) | `shopify.printing.print(url, { printer })` direktno, HTML ili PNG | POS 11.11.0+; papir 80 mm (i 58 mm); 203 dpi |
| Star TSP143 / mC-Print3 / mPOP | isto kao Epson | podržani u Shopify POS-u |
| **A4 mrežni štampač** (bilo koji AirPrint/Mopria) | `shopify.printing.print(url)` bez `printer` → sistemski dijalog | iOS: PDF ili HTML; **Android ne štampa PDF**, tamo šalji HTML; jedan dodatni dodir. A4 iz modula Računi na računaru ide iz pregledača |
| **Zebra** | nije podržana kao štampač računa u Shopify POS-u | koristi se za etikete; ako klijent insistira, samo preko lokalnog agenta (ZPL/raw 9100), faza 3+ |

- QR na termalnom računu mora fizički imati 40–50 mm: na 203 dpi to je ~320–400 tačaka. Renderuj PNG
  u tačnoj širini štampača (80 mm ≈ 576 tačaka, 58 mm ≈ 384) i **izmeri odštampan QR na uređaju**,
  jer PU proverava dimenzije.
- Tihu štampu na A4 mrežni štampač (bez dijaloga) i Zebru može da preuzme isti lokalni agent u radnji
  koji radi sa L-PFR-om (IPP / port 9100). Ovo je opcija, ne deo prve faze.

## 7a. Fiskalna kutija (naš Linux uređaj za radnju), faza 3

Umesto „agenta na nekom računaru“ isporučujemo **sopstveni uređaj**: mali računar sa našim Linux
sistemom koji se uključi u ruter i radi sam. Niko u radnji ne dira karticu, drajvere ni podešavanja.

- **Hardver:** bez ventilatora, sa satom realnog vremena na bateriju (L-PFR mora imati tačno vreme i
  posle nestanka struje): npr. Raspberry Pi 5 sa RTC baterijom ili mali x86 računar; ugrađen USB čitač
  pametnih kartica; Ethernet. Kartica se ubaci jednom pri pripremi uređaja kod nas.
- **Sistem:** minimalan Debian/Ubuntu, koren sistema samo za čitanje, atomska ažuriranja sa vraćanjem
  na prethodnu verziju (A/B), daljinsko praćenje stanja (L-PFR, kartica, vreme, mreža, štampač).
  Pri podizanju pokreće samo naše servise:
  1. **L-PFR**: odobren softverski L-PFR drugog proizvođača (npr. Badi/StoreBuddy, radi na Linux/ARM).
     `TODO(ugovor)`: OEM/preprodajni ugovor sa proizvođačem (licenca po uređaju, ažuriranja, podrška).
     Sopstveni L-PFR tek kasnije, kao poseban proizvod sa posebnim odobrenjem PU.
  2. **Naš agent**: odlazna veza ka e-mostu, prosleđivanje računa L-PFR-u, automatski PIN.
  3. **Štampa** (opciono): mrežni ili USB termalni štampač (ESC/POS) i A4 za radnje bez Shopify POS-a.
- **Priprema uređaja:** u e-mostu „Dodaj fiskalnu kutiju“ → serijski broj → vezivanje za Shopify
  lokaciju i bezbednosni element; uređaj se sam javi posle uključenja.
- **Kasnije, opciono: kasa.** Ista kutija sa ekranom osetljivim na dodir pokreće naš ekran kase u
  kiosk režimu, za klijente bez Shopify POS-a. To je i dalje **naš isti ESIR** (isti kod i isto
  odobrenje); svaka promena izgleda računa i dalje traži novo odobrenje PU.

## 8. Bezbednost

- Bezbednosni element (PFX), lozinka, PAC i PIN se čuvaju šifrovano (`[KMS/Vault]`), nikad se ne
  loguju i nikad se ne vraćaju kroz API.
- Audit log svakog zahteva i odgovora (bez tajni), append-only.
- URL-ovi okruženja se ne zakucavaju; za V-PFR čitaju se iz sertifikata (OID `1.3.6.1.4.1.49952.X.Y.7`).

## 9. Obavezne ESIR funkcije (važi za `TaxCoreProvider` i odobrenje PU)

Elektronski žurnal sa pretragom (min. 30 dana), prikaz aktivnih poreskih stopa, izveštaj
„presek stanja“ za period (broj računa po vrsti, artikli, iznosi po načinu plaćanja),
podrška za GTIN, zaokruživanje half-up na 2 decimale, sve vrste računa iz klasifikacije
`[Napredni | Za sopstvene potrebe]`.

## 10. Faze i kriterijumi prihvatanja

1. **Faza 0:** `FiscalProvider` interfejs; postojeći Minimax kod izvučen u `MinimaxProvider`
   bez promene ponašanja. Prihvatanje: svi postojeći testovi Računa zeleni, isti dokumenti u Minimax-u
   na probnoj prodavnici (režim obuke).
2. **Faza 1:** zajednički izlaz: zapis u `fiskal.racuni`, termalni HTML/PNG (58/80 mm) i A4 PDF iz
   žurnala; POS UI extension (okidač, prikaz, štampa na Epson/Star). Radi i sa `MinimaxProvider`-om
   ako je odgovor na „brz dobitak“ iz 2b pozitivan.
3. **Faza 2:** `TaxCoreProvider` na sandbox V-PFR-u: svi tokovi iz 2a (avans, konačni sa refundacijom
   avansa, storno, transport, POS prodaja i povraćaj), odvojeno razduženje zaliha i knjiženje iz 2b.
   Prijava na sandbox portal PU i sertifikati teku paralelno od prvog dana.
4. **Faza 3:** L-PFR preko **fiskalne kutije** (7a): Linux slika, agent, ugrađen L-PFR, priprema
   uređaja i daljinsko praćenje (procena 15–25 dana uz agent), svi slučajevi iz „Ručno testiranje
   ESIR proizvoda“, uzorci računa i upitnik za prijavu PU. `VendorEsirProvider` samo ako klijent
   mora da radi bez Minimax-a pre rešenja PU.

Testovi koji moraju postojati: primeri zaokruživanja iz PU dokumenta (5,1 → 5,10; 10,267 → 10,27;
20,143 → 20,14; 0,123 × 9,90 → 1,22), refundacija bez reference mora da padne, nepostojeća poreska
oznaka mora da padne, timeout posle potpisa ne sme da napravi duplikat, konačni posle neuspele
refundacije avansa ne sme da se izda, ista porudžbina preko oba provajdera daje iste iznose po stopi
do pare, zalihe se ne razdužuju dvaput (Minimax provajder razdužuje sam, naš put poseban izlaz).

## 11. Pravila rada

- Ne izmišljaj polja API-ja: koristi samo `docs/`. Ako nešto nije definisano, pitaj i predloži opciju.
- Pre svake faze napiši kratak plan, pa tek onda kod. Posle faze: šta je urađeno, šta nije, rizici.
- Svaka poslovna odluka koja zavisi od propisa (npr. ko je izdavalac računa, kada treba ID kupca)
  se označava `TODO(pravno)` i ide na proveru knjigovođi.
