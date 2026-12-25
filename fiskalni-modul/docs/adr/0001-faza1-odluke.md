# ADR 0001: Odluke faze 1

- **Status:** prihvaćeno nalogom vlasnika od 2026-12-25 („uradi sve što treba, kreni odmah“). Vlasnik može da promeni svaku stavku. Opus pregled je u toku, a nalazi se upisuju ispod svake odluke.
- **Kontekst:** `requirements-matrix.md`, `registar.md`, `reference-api.md`, `dokazi/sandbox-2026-12-25.md`.

## (a) Sopstveni odobreni ESIR ili white-label
**Odluka:** sopstveni ESIR, „Prenosivo (Napredni)“.
**Zašto:** registar pokazuje da je javni API ESIR odobriv u tom razredu (FiskalAPI, Otkucaj, eFiskalizacija.cloud, Tezga). White-label bi nas vezao za tuđe verzije i cene.

## (b) Podnosilac, vrsta i razred odobrenja, rad pre odobrenja
**Odluka:**
- Podnosilac je firma vlasnika, koja je već registrovana kao dobavljač na TAP sandbox-u. eMost je prvi klijent, ne podnosilac.
- Pre rešenja nema rada sa stvarnim računima, samo sandbox i obuka (R-006, R-008).

**Otvoreno:** PU-02, PU-03, PU-07.

## (c) Strategija PFR-a
**Odluka vlasnika (2026-12-25): za sada samo V-PFR, bez L-PFR-a.**
- Prvo odobrenje je **ESIR za internet prodavnicu (daljinsku trgovinu)**, sa V-PFR-om i fajl sertifikatom. Upitnik to dozvoljava: „Сваки ЕСИР производ мора имати могућност рада са Л-ПФР сервисом, осим у случају интернет продавнице.“ Uzorak potpisan L-PFR-om se tada ne traži (R-119).
- **Posledica:** kasa u radnji (Shopify POS u prodavnici) ne sme da koristi ovu verziju. Ona ulazi kasnije, kao nova verzija sa L-PFR adapterom i novim zahtevom (Uredba čl. 9).
- Pametna kartica se ne podržava. Upitnik: „када изаберете барем једну опцију и сачувате одговоре, остале постају опционе“.
- Arhitektura ostaje spremna za L-PFR (PfrAdapter), ali se L-PFR ne gradi ni ne prijavljuje u ovoj verziji.

## (d) Mašina stanja
**Odluka:**
- Spoljna stanja su `created → sent → fiscalized | failed | unknown`. Interna stanja ostaju iz prototipa: RECEIVED, SUBMITTING, FISCALIZED, REJECTED, NOT_FISCALIZED, OUTCOME_UNKNOWN, RECONCILING.
- Pre svakog ponavljanja ide provera `GET /invoices/{requestId}`. Kao „ne postoji“ se tumači samo telo `null` ili 404.
- Provera se ne radi pre isteka **perioda mirovanja** posle vremena isteka prvog slanja, jer V-PFR ne odbacuje duplikate (E-06). Period mirovanja je konfigurabilan, podrazumevano 2 minuta, dok se ne izmeri (UNVERIFIED).

**Dopuna posle Opus pregleda** (`pregledi/2026-12-25-opus-idempotentnost.md`):
- Svaki pokušaj se upisuje pre slanja: `{requestId, početak, rok, url, otisak sertifikata, UID}`. Period mirovanja se računa od kraja pokušaja.
- „Ne postoji“ važi tek posle **dva** odgovora `null`, razmaknuta bar za jedan period mirovanja. 404 i prazno telo se tumače kao „nejasno“.
- Nijedno ponavljanje bez prethodnog GET-a. 409 i 503 se tumače kao „ishod nepoznat“, a „privremeno“ je samo 429.
- RequestId se pravi po pokušaju (organizacija, zapis, broj pokušaja). Provera ide po svim ranijim RequestId-evima; ako se nađe više računa, stanje je DUPLIKAT, uz alarm i storno.
- Pre stanja FISCALIZED proverava se da je račun naš: `signedBy`/`requestedBy`, vrsta iz brojača i iznos.
- Idempotentnost važi i po prodaji: jedinstven indeks (organizacija, prodavnica, porudžbina, vrsta, transakcija, deo).
- Spoljna stanja: `failed` samo za REJECTED i ZA_PREGLED. NOT_FISCALIZED i RECONCILING se prikazuju kao `unknown`, što znači „ne šalji ponovo novim ključem“.
- **Transakcija u bazi se nikad ne drži otvorena preko PFR poziva.** SUBMITTING i pokušaj se commit-uju pre HTTP poziva.
- Sweeper na startu i periodično prebacuje zapise zaostale u SUBMITTING ili RECEIVED.

## (e) Model tenant-a
**Odluka:**
- Hijerarhija je organizacija → obveznik (PIB) → poslovni prostor → prodajno mesto. `organization_id` stoji u svakoj tabeli i u svakoj poruci u redu.
- PostgreSQL RLS je `ENABLE` i `FORCE` na svim tabelama tenant-a. Kontekst se postavlja sa `SET LOCAL app.organization_id` u transakciji.
- Aplikacija radi pod ulogom koja nije vlasnik tabela i nema `BYPASSRLS`. Testovi idu kroz tu istu ulogu.

## (f) Javni API i sloj kompatibilnosti
**Odluka:**
- REST `/v1`, JSON, OpenAPI 3.1. `Idempotency-Key` je obavezan na svakom POST-u. Isti ključ sa drugim telom vraća 409, a isti ključ sa istim telom vraća isti rezultat.
- API ključevi su po tenant-u, sa prefiksom `test_` ili `live_`. Test ključ radi samo prema sandbox-u i za obuku, a live ključ samo prema produkciji. Podaci su potpuno odvojeni.
- Webhook-ovi su potpisani HMAC-SHA256 nad timestamp-om i telom; odstupanje veće od 5 minuta se odbija. Ponavljaju se sa rastućim razmakom.
- API ključevi se čuvaju samo kao heš. Idempotency-Key važi po (organizacija, okruženje) i ne ističe.
- Sloj kompatibilnosti za eMost dolazi kasnije, kad stigne odgovor EM-01.

## (g) Bezbednosni element
**Odluka:**
- V-PFR traži sertifikat na serveru, pa se .pfx obveznika čuva **šifrovan po tenant-u** (envelope, KMS ključ po tenant-u). Dešifruje se samo u memoriji worker-a.
- Nikad se ne loguje. Pristup se beleži u audit log.

**Otvoreno:** da li je čuvanje dozvoljeno i pod kojim uslovima (PU-09), što se rešava iz pravilnika o bezbednosnom elementu. Do tada koristimo samo sandbox sertifikate.

**Dopuna posle Opus pregleda:**
- PFR pozivi i tajne su samo u worker-u; `api` samo upisuje posao u red.
- Glavni sertifikat dobavljača ne ide u runtime posle prvog testa veze. Za uzorke se traži poseban .pfx za poslovni prostor.
- URL PFR-a sme da bude samo sa liste dozvoljenih po okruženju, i proverava se prema OID-u iz sertifikata. Tenant ne može da ga promeni.
- PAC i lozinka se redaktuju u svakom logu i izveštaju o grešci.

## (h) Žurnal, čuvanje, backup
**Odluka:**
- Žurnal je append-only: okidač u bazi zabranjuje `UPDATE` i `DELETE` nad izdatim računima. Ispravka ide samo refundacijom.
- PDF, žurnal i QR idu u S3 sa Object Lock-om.
- **Ništa se ne briše dok PU ne odgovori o roku čuvanja** (PU-13).
- Backup: PITR, uz kvartalni test vraćanja.

## (i) Stack i infrastruktura
**Odluka:**
- Node 22, TypeScript strict, NestJS kao modularni monolit sa odvojenim procesima `api` i `worker`. PostgreSQL 16, SQS, S3.
- Lokalno i u CI: PostgreSQL u kontejneru ili instaliran, a umesto SQS-a jedna `outbox` tabela.
- Jezgro iz `fiskalni-modul/jezgro` se koristi kao biblioteka: novac, sastavljanje, PFR konektori, avansni lanac.
- Region za podatke: EU (UNVERIFIED da li sme van Srbije, PU-14).

## (j) Verzije i izdanja
**Odluka:**
- SemVer. ESIR broj na računu je IB odobrenja + „/“ + verzija (R-056). Verzija se vidi u `/v1/status` i u aplikaciji.
- Svaka promena izgleda računa znači novo odobrenje (R-018). Build za predaju se zamrzava i dobija SHA-256 heš.

**Dopuna (Uredba o registru elemenata EFU, čl. 9):** „У случају промена на елементу … дужно је да поднесе нов захтев … за сваки елемент … на кога ће утицати промена.“ Ovo je strože od TAP pomoći. Posledice:
- **Odobreni element ESIR-a se drži malim i stabilnim.** To su: sastavljanje računa, komunikacija sa PFR-om, mašina stanja, prikaz i štampa računa, žurnal i izveštaji koje traži upitnik.
- **Sve što se često menja je van elementa i koristi samo javni API:** konektori (eMost, Shopify, Minimax), naplata, webhook isporuka, administracija tenant-a, infrastruktura.
- Svaka promena unutar elementa znači novu verziju i novi zahtev. Promene se skupljaju u planirana izdanja, a ne objavljuju se kontinuirano.
- Da li se promena infrastrukture i nova integracija bez izmene elementa računaju kao promena elementa, nije rešeno dokumentacijom. To je jedno od retkih pitanja za PU.

**Dopuna (elektronska dostava, 2026-12-25):** upitnik kaže „ЕСИР мора да подржава електронску доставу за све врсте фискалних рачуна које подржава.“ (R-115). Ručni test PU to proverava.
- **U elementu ESIR-a:**
  - elektronski oblik računa: PDF, tekst žurnala doslovno i link za proveru umesto QR koda (R-155), preko `GET /v1/receipts/:id/{pdf,txt,png}`;
  - jedno osnovno slanje mejlom, za ručni test;
  - štampa na termalnom štampaču (ESC/POS) i A4.
- **Van elementa (eMost):** mejlovi sa izgledom, šablonima i obaveštenjima, SMS i dostava kroz aplikaciju. Koristi se samo javni API.
- Elektronska dostava kupcu ide samo uz njegovu saglasnost, osim kod prodaje isključivo preko interneta (Pravilnik o vrstama fiskalnih računa, čl. 13 st. 2; `odgovori-iz-propisa.md`).

