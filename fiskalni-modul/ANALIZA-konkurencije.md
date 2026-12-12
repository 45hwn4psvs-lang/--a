# Analiza konkurencije: ESIR rešenja u Srbiji (decembar 2026.)

Izvori: javna dokumentacija i OpenAPI specifikacije dobavljača, preuzeto 12.12.2026.
Tvrdnje dobavljača nisu nezavisno proverene; broj odobrenja (IB) proveriti u registru PU.

## Pregled

| Dobavljač | Šta je | IB / klasa | PFR | Prodaja u radnji? | API |
|---|---|---|---|---|---|
| **Tezga eKasa** (GoSimple) | cloud ESIR + kasa u pregledaču | IB 1597, v1.1, Napredni (rešenje od 03.07.2026) | V-PFR, uz to podrška za L-PFR drugog dobavljača | da, preko svoje kase (ne Shopify POS) | REST, `X-Tezga-Api-Key` (+HMAC), OpenAPI javan |
| **Teron** | lokalni middleware (port 3566) + sopstveni L-PFR + cloud | ESIR i L-PFR (u test primerima „1060/1.2“) | L-PFR i V-PFR | da | REST, Bearer, bez webhook-a |
| **Otkucaj** | besplatni cloud ESIR | IB 1651 / 1667, klasa 3 (Napredni) | demo / L-PFR / V-PFR, isti API ugovor | da | REST `/api/v1`, Bearer |
| **FiskalAPI** | cloud ESIR za online prodaju | IB 1609, Napredni | V-PFR | ne (online) | REST, Bearer |
| **eFiskalizacija.cloud** | cloud ESIR + SEF | IB 1522 | V-PFR | – | REST + HMAC |
| **BokaPOS** | cloud ESIR | IB 1774, **samo daljinska trgovina** | V-PFR | **ne** | OpenAPI, OAuth2, najbolji model pouzdanosti |
| **NetRačuni** (Shopify app) | Shopify online porudžbine | IB nije naveden | – | ne, nema podrške za Shopify POS | – |

Napomene: OFS P5 je za Republiku Srpsku (ne za Srbiju). CroFisc je hrvatska Shopify aplikacija,
ali je jedini primer koji radi fiskalizaciju **u Shopify POS-u** sa štampom 80 mm/A4.

## Glavni zaključci

1. **Niko u Srbiji ne pokriva fiskalizaciju direktno u Shopify POS-u.** Shopify na stranici
   „zahtevi po zemljama“ ne pominje Srbiju; sav teret usklađenosti je na našem modulu.
   Tezga povezuje Shopify, ali prodaja u radnji ide kroz njenu kasu, ne kroz Shopify POS.
2. **Odobrenje je dostižno.** Bar 4 cloud ESIR-a su odobrena u 2026. (Tezga, FiskalAPI, Otkucaj…),
   uključujući preduzetnike, i u klasi „Napredni“.
3. **Za prodaju u radnji zakon traži i L-PFR** (čl. 6 st. 4 Zakona o fiskalizaciji). Tezga i Otkucaj
   rešavaju to tako da rade sa L-PFR-om bilo kog odobrenog dobavljača, bez promene API ugovora.
4. **Svi imaju isti oblik API-ja** jer prate TaxCore model. Dizajn ne treba izmišljati.

## Šta preuzimamo (dizajn)

- **Model:** `invoiceType × transactionType`, `payments[]` sa 7 zvaničnih tipova, `buyerId` kao
  `šifra:broj`, `referentDocumentNumber/DT`, poreske oznake iz PFR-a (nikad zakucane).
- **Tokovi kao jedan poziv:** refundacija po ID-u originala (i delimična, sa ograničenjem količina);
  storno greškom izdatog računa (refundacija sa sopstvenim PIB-om kao kupcem); kopija; „slučaj avansa“
  (avans → dodatne uplate → `zatvori`: Avans Refundacija pa Promet Prodaja; ako refundacija ne prođe,
  konačni račun se NE izdaje); automatska Kopija Refundacije sa linijom za potpis kod gotovine.
- **Pouzdanost (najbolji je BokaPOS):** obavezan `Idempotency-Key`/`externalId`, rezervisan pre poziva PFR-a;
  isti ključ i isto telo vraća isti dokument, isti ključ i drugo telo vraća 409. Stanja:
  `RECEIVED → SUBMITTING → FISCALIZED | REJECTED | NOT_FISCALIZED | OUTCOME_UNKNOWN → RECONCILING`.
  `OUTCOME_UNKNOWN` se nikad ne šalje ponovo automatski. Retry samo za 409/429/503/mrežu, nikad za 422.
- **Kad PFR nije dostupan (Tezga):** dokument se čuva, odgovor je 202 sa `ok:false`, modul sam ponavlja
  fiskalizaciju i javlja webhook-om (`racun.fiskalizovan`, `racun.greska`, `refundacija.izvrsena`, `storno.izvrsen`).
- **Webhook-ovi:** potpisani (HMAC ili Ed25519), isporuka „bar jednom“, retry 1, 5, 15, 60, 360 min.
- **Prikaz računa:** iz odgovora vratiti PFR broj, brojač, vreme, URL za proveru, QR, i **renderovan
  račun** (HTML/PNG za 58/80 mm, PDF za A4) plus javni link. OFS zabranjuje štampu „sirovog“ journal teksta;
  štampamo renderovanu verziju koja sadrži journal bez izmena.
- **Status endpoint** (Otkucaj): okruženje (sandbox/produkcija), da li je fiskalno, spremnost, problemi.
  Pri pokretanju proveriti okruženje da test ne bi gađao produkciju (Tezga).
- **Bezbednost:** bezbednosni element šifrovan i nikad vraćen kroz API; API ključevi hešovani,
  vezivanje ključa za IP (Tezga).

## Zamke koje su drugi već našli

- `RequestId` ka pravom V-PFR-u: Otkucaj prijavljuje da mora biti **broj** (GUID je vraćao 400);
  Teron kaže „32 hex“. Proveriti u sandbox-u pre implementacije.
- Journal stiže sa CRLF krajevima redova; pravi PFR ne štampa red „Povraćaj“ (kusur).
- QR ide između poslednje `====` linije i „KRAJ FISKALNOG RAČUNA“; ništa naše ispod te linije.
- Sandbox i produkcija imaju odvojene bezbednosne elemente.
- Automatsko zatvaranje avansa radi samo ako su svi avansi izdati kroz isti ESIR (Teron).
- Otkucaj tumači: kartica naplaćena na online checkout-u pre isporuke je **avans**. Za Shopify online
  porudžbine to proveriti sa knjigovođom; za POS prodaju u radnji je Promet Prodaja.

## Praznine koje naš modul mora da pokrije (niko ih nema za Shopify POS)

- izdavanje računa u trenutku naplate u Shopify POS-u (POS UI extension) i štampa na POS štampaču
  (`shopify.printing`, HTML/slika; PDF ne ide na štampač računa);
- isključivanje ili označavanje Shopify-jevog nefiskalnog računa;
- zamena robe (refundacija + nova prodaja), podeljena plaćanja, poklon kartice → tip plaćanja;
- unos ID kupca / PIB-a na kasi i Kopija Refundacije sa potpisom;
- mapiranje Shopify lokacije → poslovni prostor → bezbednosni element;
- povraćaji kroz Shopify return flow, uključujući povraćaj u drugoj radnji;
- skidanje stanja preko e-mosta bez duplog skidanja kada magacin vodi Shopify.

## Cene na tržištu (orijentaciono)

Tezga 990–2.390 RSD/mes (do 3.000 računa), FiskalAPI 1,5–9 RSD po računu,
eFiskalizacija.cloud 0,50 € po dokumentu ili 50 €/mes po prostoru, Otkucaj besplatan,
NetRačuni 3.000–4.500 RSD / 6 meseci.
