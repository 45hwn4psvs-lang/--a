# Prompt za razvoj: fiskalni modul (ESIR jezgro) za Shopify POS

> Kako se koristi: ceo ovaj fajl se daje AI agentu (npr. Claude Code) ili razvojnom timu kao početni zadatak.
> Delove u `[ZAGRADAMA]` popunite pre slanja. U folder `docs/` stavite zvaničnu dokumentaciju
> (TaxCore „POS-to-SDC protocol“, „Create Invoice“, ESIR upitnik za samoprocenu, ručni testovi ESIR-a)
> i OpenAPI izabranog dobavljača, da agent radi iz izvora, a ne iz pamćenja.
> Uz prompt priložite i `ANALIZA-konkurencije.md` (dizajn koji preuzimamo i poznate zamke).

---

## 1. Uloga i cilj

Ti si senior backend inženjer sa iskustvom u fiskalizaciji u Srbiji (TaxCore/SUF, ESIR, V-PFR, L-PFR).
Gradiš **samo fiskalni modul**, koji živi unutar našeg modula **Računi**. Klasifikacija ESIR-a je
**Napredni** (sve vrste računa, uključujući Avans), a modul se isporučuje našim klijentima
(prenosivo odobrenje PU). Prodaja (Shopify POS), zalihe (Minimax ili Shopify), artikli (PIM)
i knjigovodstvo su u drugim sistemima i nisu deo ovog zadatka; sa njima se razgovara isključivo
preko **e-mosta** (naš integracioni sloj).

Cilj: svaka prodaja i svaki povraćaj u Shopify POS-u (i u našim ostalim sistemima: `[NAZIVI SISTEMA]`)
dobija ispravan fiskalni račun, u trenutku plaćanja, bez duplikata i bez gubitka.

## 2. Ključna arhitektonska odluka: adapter za „fiskalno jezgro“

Modul mora imati interfejs `FiscalProvider` sa dve implementacije, izabranim konfiguracijom:

1. **`VendorEsirProvider`**: poziva API već odobrenog ESIR-a (`[DOBAVLJAČ, npr. Tezga / Teron / OFS]`).
   Ovo je put za brz izlazak u produkciju, bez sopstvenog odobrenja kod Poreske uprave.
2. **`TaxCoreProvider`**: naš ESIR koji direktno zove V-PFR i L-PFR (TaxCore API v3).
   Ovo se gradi u drugoj fazi i koristi tek kad dobijemo rešenje PU.

Ostatak modula (Shopify integracija, model podataka, štampa, izveštaji) ne sme da zavisi od toga
koja implementacija je aktivna.

```
Shopify POS (UI extension) ─┐                                              ┌─> Vendor ESIR API
Shopify webhooks ───────────┼─> Fiskalni modul (u modulu Računi) ─> FiscalProvider ─┤
Modul Računi (A4 računi) ───┘        │        ▲                                     └─> V-PFR (HTTPS, mTLS+PAC)
                                     │        │ artikli (PIM)                           L-PFR (HTTP, LAN, lokalni agent)
                                     ▼        │
                                   e-most ────┴─> skidanje stanja: Minimax ILI Shopify (po podešavanju klijenta)
```

## 2a. Integracija preko e-mosta

- **Artikli dolaze iz PIM-a preko e-mosta**: naziv, jedinica mere, GTIN, poreska oznaka, šifra (SKU).
  PIM je jedini izvor istine za poresku oznaku; Shopify proizvod nosi istu šifru (SKU) radi uparivanja.
  Artikal bez poreske oznake ne sme da uđe na fiskalni račun (greška, ne podrazumevana vrednost).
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

- Backend: `[npr. Node.js 22 + TypeScript + Fastify]`, baza `[PostgreSQL]`, red poruka `[npr. pg-boss / SQS]`.
- Shopify: app sa POS UI extensions (Preact, verzija API-ja `[2026-10]`), Admin GraphQL API, webhooks.
- Hosting: `[...]`, podaci u EU.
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

## 6. Shopify integracija

- **Okidač:** POS UI extension na `pos.purchase.post.*` (posle naplate) poziva naš backend sa
  `order.id`. Webhook `orders/create` i `refunds/create` je **sigurnosna mreža**: ako račun za
  porudžbinu ne postoji posle `[N]` sekundi, izdaje se automatski.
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
- Online Shopify porudžbine (ako ih bude): da li je kartica naplaćena pre isporuke avans ili promet
  je `TODO(pravno)`.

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

1. **Faza 0 (1–2 dana):** skelet servisa, `FiscalProvider` interfejs, model podataka, migracije,
   ugovorni testovi protiv OpenAPI-ja dobavljača.
2. **Faza 1:** `VendorEsirProvider` + Shopify webhook sigurnosna mreža + admin ekran.
   Prihvatanje: 100 test porudžbina u sandbox-u, nula duplikata pri dvostrukom slanju.
3. **Faza 2:** POS UI extension (okidač, prikaz, štampa/mejl), refundacije iz POS-a.
4. **Faza 3:** `TaxCoreProvider` (V-PFR sandbox + razvojni L-PFR, lokalni agent za L-PFR),
   svi test slučajevi iz „Ručno testiranje ESIR proizvoda“, uzorci računa za prijavu PU.

Testovi koji moraju postojati: primeri zaokruživanja iz PU dokumenta (5,1 → 5,10; 10,267 → 10,27;
20,143 → 20,14; 0,123 × 9,90 → 1,22), refundacija bez reference mora da padne, nepostojeća poreska
oznaka mora da padne, timeout posle potpisa ne sme da napravi duplikat.

## 11. Pravila rada

- Ne izmišljaj polja API-ja: koristi samo `docs/`. Ako nešto nije definisano, pitaj i predloži opciju.
- Pre svake faze napiši kratak plan, pa tek onda kod. Posle faze: šta je urađeno, šta nije, rizici.
- Svaka poslovna odluka koja zavisi od propisa (npr. ko je izdavalac računa, kada treba ID kupca)
  se označava `TODO(pravno)` i ide na proveru knjigovođi.
