# Odgovori iz propisa i zvanične dokumentacije (PU-01..PU-22 i mejl 01)

Datum preuzimanja svih izvora: 2026-12-25. Statusi: **Rešeno** (izvor kaže direktno), **Delimično** (deo pitanja ostaje), **nije rešeno dokumentacijom**. „Zaključak“ označava naše tumačenje, ne tekst izvora.

## Ograničenje: tekstovi propisa nisu pročitani

- Na pravno-informacioni-sistem.rs ELI adresa vraća samo praznu aplikaciju (JavaScript). Tekst učitava sa poddomena (`reg.`, `slgl.` …), koje mreža ove sesije ne dozvoljava.
- PURS stranice Zakona, uredbe i pravilnika preuzete su bez teksta akta: vide se naziv i brojevi glasnika.
- Zato **nisu pročitani**: Zakon o fiskalizaciji (ni izmena 80/26), Uredba o registru elemenata EFU, Pravilnik o bezbednosnom elementu i Pravilnik o čuvanju podataka u internoj memoriji. Uredba je citirana samo posredno, preko TAP stranice koja je prepričava.
- Pre slanja mejla treba pročitati ta četiri akta. Potrebno je dozvoliti poddomene ili ručno preuzeti tekstove. Stavke označene sa (*) mogu tada dobiti odgovor.

## A. PU-01..PU-22

### PU-01 Vrsta odobrenja
**Status:** Rešeno

Prenosivo je za proizvod koji se prodaje obveznicima. Napredni izdaje sve vrste računa. Cloud je predviđen način instalacije. Zaključak: „Prenosivo (Napredni)“ je ispravno i za više PIB-ova. U PURS registru postoje javni fiskalni API proizvodi u tom razredu (pregled u `registar.md`).

> „подносилац захтева планира да продаје свој производ пореским обвезницима (т.ј. да „пренесе” одобрење својим купцима)“
> — TAP pomoć, „Детаљи апликанта“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%94%D0%B5%D1%82%D0%B0%D1%99%D0%B8-%D0%B0%D0%BF%D0%BB%D0%B8%D0%BA%D0%B0%D0%BD%D1%82%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Путем интернета (клауд сервис), и“
> — TAP pomoć, „Инсталација ЕСИР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%98%D0%BD%D1%81%D1%82%D0%B0%D0%BB%D0%B0%D1%86%D0%B8%D1%98%D0%B0-%D0%95%D0%A1%D0%98%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-02 Da li klijentska aplikacija (samo šalje stavke) mora na odobrenje
**Status:** nije rešeno dokumentacijom

Nijedan pročitan izvor ne pominje aplikaciju koja samo šalje podatke ESIR-u. Definicija ESIR-a je relevantna: ako se za eMost može reći da obveznik u njega unosi promet i da se iz njega izdaje račun, postoji rizik da se i eMost smatra delom ESIR-a. (*)

> „у који обвезник фискализације уноси податке о промету и из којег се издаје фискални рачун;“
> — TAP pomoć, „Техничко упутство за административни и технички преглед функционалности ЕСИР-а или Л-ПФР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/116828015/%D0%A2%D0%B5%D1%85%D0%BD%D0%B8%D1%87%D0%BA%D0%BE-%D1%83%D0%BF%D1%83%D1%82%D1%81%D1%82%D0%B2%D0%BE-%D0%B7%D0%B0-%D0%B0%D0%B4%D0%BC%D0%B8%D0%BD%D0%B8%D1%81%D1%82%D1%80%D0%B0%D1%82%D0%B8%D0%B2%D0%BD%D0%B8-%D0%B8-%D1%82%D0%B5%D1%85%D0%BD%D0%B8%D1%87%D0%BA%D0%B8-%D0%BF%D1%80%D0%B5%D0%B3%D0%BB%D0%B5%D0%B4-%D1%84%D1%83%D0%BD%D0%BA%D1%86%D0%B8%D0%BE%D0%BD%D0%B0%D0%BB%D0%BD%D0%BE%D1%81%D1%82%D0%B8-%D0%95%D0%A1%D0%98%D0%A0%2D%D0%B0-%D0%B8%D0%BB%D0%B8-%D0%9B%2D%D0%9F%D0%A4%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-03 Klijentska aplikacija prikazuje ili štampa žurnal i QR
**Status:** nije rešeno dokumentacijom

Izvor ne kaže da li je tuđi prikaz deo odobrenog ESIR-a. Kaže samo da promena izgleda dostavljenih računa mora da se prijavi. Zaključak: prikaz bez izmene žurnala i QR-a je i dalje otvoreno pitanje. (*)

> „Промене које се врше на производу, а које мењају функционалност или изглед достављених рачуна морају бити пријављене“
> — TAP pomoć, „Промена на производу за кога је одобрење издато“, https://tap.sandbox.suf.purs.gov.rs/Help/view/143523649/%D0%9F%D1%80%D0%BE%D0%BC%D0%B5%D0%BD%D0%B0-%D0%BD%D0%B0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D1%83-%D0%B7%D0%B0-%D0%BA%D0%BE%D0%B3%D0%B0-%D1%98%D0%B5-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B5%D1%9A%D0%B5-%D0%B8%D0%B7%D0%B4%D0%B0%D1%82%D0%BE/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-04 Koje promene traže novo odobrenje
**Status:** Delimično

Novo odobrenje traži svaka promena koja menja **funkcionalnost ili izgled računa**, dakle šire od samog izgleda. Podnosi se nova prijava sa novom verzijom i uzorcima. Zaključak: dodavanje L-PFR-a je promena funkcionalnosti. Za promenu API-ja, novu klijentsku integraciju, infrastrukturu i ispravku greške bez uticaja na funkciju nema odgovora.

> „Апликант ће у том случају поднети нову пријаву за технички преглед у којој ће ажурирати хардверску и/или софтверску верзију производа“
> — TAP pomoć, „Промена на производу за кога је одобрење издато“, https://tap.sandbox.suf.purs.gov.rs/Help/view/143523649/%D0%9F%D1%80%D0%BE%D0%BC%D0%B5%D0%BD%D0%B0-%D0%BD%D0%B0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D1%83-%D0%B7%D0%B0-%D0%BA%D0%BE%D0%B3%D0%B0-%D1%98%D0%B5-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B5%D1%9A%D0%B5-%D0%B8%D0%B7%D0%B4%D0%B0%D1%82%D0%BE/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Добављач ће исправити све уочене грешке које нису у сагласности са издатим одобрењем и спецификацијом производа“
> — TAP pomoć, „Одговорност добављача као носиоца одобрења“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9E%D0%B4%D0%B3%D0%BE%D0%B2%D0%BE%D1%80%D0%BD%D0%BE%D1%81%D1%82-%D0%B4%D0%BE%D0%B1%D0%B0%D0%B2%D1%99%D0%B0%D1%87%D0%B0-%D0%BA%D0%B0%D0%BE-%D0%BD%D0%BE%D1%81%D0%B8%D0%BE%D1%86%D0%B0-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B5%D1%9A%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-05 Oznaka verzije i prikaz
**Status:** Rešeno

ESIR broj je IB odobrenja i softverska verzija, npr. `157/1.0`. Obavezan je na svim računima. Softverski proizvod mora imati lako dostupne podatke o proizvođaču, serijskom broju i verziji (npr. ekran „O programu“). Za API zahtev videti stavku M-5.

> „ЕСИР број представља комбинацију идентификационог броја (ИБ) одобрења тог ЕСИР производа и његове софтверске верзије, раздвојених косом цртом.“
> — TAP pomoć, „ЕСИР број“, https://tap.sandbox.suf.purs.gov.rs/Help/view/387096995/%D0%95%D0%A1%D0%98%D0%A0-%D0%B1%D1%80%D0%BE%D1%98/sr-Cyrl-RS (preuzeto 2026-12-25)

> „У Случају да је ЕСИР софтверски производ, мора да има лако приступачне информације: Произвођач, Серијски број, верзија софтвера“
> — TAP pomoć, „ЕСИР Упитник - листа за самопроцену“, https://tap.sandbox.suf.purs.gov.rs/Help/view/167305760/%D0%95%D0%A1%D0%98%D0%A0-%D0%A3%D0%BF%D0%B8%D1%82%D0%BD%D0%B8%D0%BA-%2D-%D0%BB%D0%B8%D1%81%D1%82%D0%B0-%D0%B7%D0%B0-%D1%81%D0%B0%D0%BC%D0%BE%D0%BF%D1%80%D0%BE%D1%86%D0%B5%D0%BD%D1%83/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-06 Taksa i trajanje
**Status:** Delimično

**Taksa: nije rešeno dokumentacijom** (ne pominje se; to nije dokaz da je nema). **Trajanje:** rok od 15 dana teče od zahteva za odobrenje, koji se podnosi tek posle uspešnog tehničkog pregleda. Rok za tehnički pregled nije naveden, pa ni prosečno ukupno trajanje.

> „Тог момента добављач добија могућност подношења захтева за одобрење од кога почиње да тече законски рок Пореске управе од 15 дана за издавање решења.“
> — TAP pomoć, „Процес одобравања“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9F%D1%80%D0%BE%D1%86%D0%B5%D1%81-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B0%D0%B2%D0%B0%D1%9A%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-07 Ko podnosi zahtev
**Status:** Rešeno

Zahtev podnosi dobavljač koji obvezniku isporučuje rešenje: naša firma. Ona je nosilac odobrenja. Mora biti pravno lice sa PIB-om ili preduzetnik registrovan u Srbiji. Zaključak: eMost ne podnosi zahtev samo zato što koristi ESIR (videti PU-02).

> „дужан је да пре испоруке једног или више елемената електронског фискалног уређаја Пореској управи електронским путем поднесе захтев“
> — TAP pomoć, „Одговорност Пореске управе“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9E%D0%B4%D0%B3%D0%BE%D0%B2%D0%BE%D1%80%D0%BD%D0%BE%D1%81%D1%82-%D0%9F%D0%BE%D1%80%D0%B5%D1%81%D0%BA%D0%B5-%D1%83%D0%BF%D1%80%D0%B0%D0%B2%D0%B5/sr-Cyrl-RS (preuzeto 2026-12-25)

> „решење Пореске Управе за одобравање компоненте ЕФУ ће бити одобрено само добављачу који је правно лице са важеђим пореским идентификационим бројем“
> — TAP pomoć, „Регистрација за одобравање ЕФУ“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%A0%D0%B5%D0%B3%D0%B8%D1%81%D1%82%D1%80%D0%B0%D1%86%D0%B8%D1%98%D0%B0-%D0%B7%D0%B0-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B0%D0%B2%D0%B0%D1%9A%D0%B5-%D0%95%D0%A4%D0%A3/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-08 Korišćenje pre rešenja (pilot)
**Status:** Rešeno

Ne. Obveznik sme da koristi samo odobren model, a zahtev se podnosi pre isporuke. Testiranje na sandbox-u je predviđeno.

> „Обвезник фискализације мора да користи само онај модел ЕСИР-а и Л-ПФР-а који је Пореска управа одобрила.“
> — TAP pomoć, „Процес одобравања“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9F%D1%80%D0%BE%D1%86%D0%B5%D1%81-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B0%D0%B2%D0%B0%D1%9A%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-09 Čuvanje .pfx sertifikata obveznika u cloud-u
**Status:** nije rešeno dokumentacijom

Nema pravila o tome da dobavljač čuva i koristi .pfx u ime obveznika, ni o ugovoru, načinu čuvanja i odgovornosti. Poznato je samo da je element vezan za obveznika i prostor, i da se opoziv traži ako je .pfx ugrožen. (*) Pravilnik o bezbednosnom elementu.

> „Неовлашћено лице не може користити безбедносни елемент, у другом пословном простору и пословној просторији“
> — PURS, Najčešća pitanja, Bezbednosni element, 1, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

> „сумњате да је приватност Ваше PFX датотеке угрожена или да је запослени злоупотребљавају“
> — PURS, Najčešća pitanja, Bezbednosni element, 5, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

### PU-10 Jedan .pfx za više kasa; limit
**Status:** Delimično

Uputstvo za ESF preporučuje („требало би“) poseban dodatni element za svaki L-PFR i svaki ESIR koji radi preko V-PFR-a. Element je vezan za jedan poslovni prostor. Limit neočitanog iznosa postavlja se samo na pametnoj kartici. **Otvoreno:** da li jedna cloud ESIR instanca sme istim .pfx-om da opslužuje više kasa istog prostora. (*)

> „требало би да затражите додатне безбедносне елементе за сваки Л-ПФР или ЕСИР који ради са В-ПФР-ом.“
> — TAP pomoć, „Захтевање додатних безбедносних елемената“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1172941471/%D0%97%D0%B0%D1%85%D1%82%D0%B5%D0%B2%D0%B0%D1%9A%D0%B5-%D0%B4%D0%BE%D0%B4%D0%B0%D1%82%D0%BD%D0%B8%D1%85-%D0%B1%D0%B5%D0%B7%D0%B1%D0%B5%D0%B4%D0%BD%D0%BE%D1%81%D0%BD%D0%B8%D1%85-%D0%B5%D0%BB%D0%B5%D0%BC%D0%B5%D0%BD%D0%B0%D1%82%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Поставља се само на безбедносном елементу у облику паметне картице.“
> — TAP pomoć, „Лимит безбедносног елемента“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1461537751/%D0%9B%D0%B8%D0%BC%D0%B8%D1%82-%D0%B1%D0%B5%D0%B7%D0%B1%D0%B5%D0%B4%D0%BD%D0%BE%D1%81%D0%BD%D0%BE%D0%B3-%D0%B5%D0%BB%D0%B5%D0%BC%D0%B5%D0%BD%D1%82%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-11 Istekao ili opozvan sertifikat
**Status:** Delimično

Istekao element više ne sme da se koristi; novi se može tražiti 30 dana pre isteka. Zaključak: ESIR mora da obustavi izdavanje za taj prostor i javi korisniku. **Otvoreno:** greške koje V-PFR vraća i ponašanje ESIR-a pri opozivu. EN stranica o obaveznoj obustavi odnosi se na E-SDC (PFR), ne na ESIR.

> „Након истека рока трајања електронског сертификата, безбедносни елемент се више не може користити.“
> — PURS, Najčešća pitanja, Bezbednosni element, 3, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

> „If current date and time is greater than expiration date and time of the digital certificate E-SDC must stop fiscalizing any invoices.“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Verify Secure Element Expiration Date and Time“, https://tap.sandbox.suf.purs.gov.rs/Help/view/909896509/Verify-Secure-Element-Expiration-Date-and-Time/en-US (preuzeto 2026-12-25)

### PU-12 Izloženi glavni sertifikat za dobavljače
**Status:** Rešeno

Da. U sandbox-u se sa glavnim sertifikatom zatraži opoziv kompromitovanog. PU tada pokreće novu registraciju, izdaje novi i stari opoziva. Uradi se sami, bez mejla. Zaključak: isti postupak pokriva i izloženu lozinku.

> „The tax authority will initiate a new registration process during which you will receive a new Developer Authentication Certificate“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Issues With Smart Card, Certificate or PIN and PAC“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1465679904/Issues-With-Smart-Card,-Certificate-or-PIN-and-PAC/en-US (preuzeto 2026-12-25)

### PU-13 Čuvanje računa i žurnala
**Status:** Delimično

Za ESIR je obavezan pretraživ elektronski žurnal za poslednjih 30 dana. Provera računa preko SUF-a moguća je 10 godina. FAQ kaže da obveznik podatke u internoj memoriji EFU čuva do prenosa PU. **Otvoreno:** oblik i mesto čuvanja, i rokovi po drugim propisima (računovodstveni, poreski). (*) Pravilnik o internoj memoriji.

> „Обавезно за последњих 30 дана“
> — TAP pomoć, „ЕСИР Упитник - листа за самопроцену“, https://tap.sandbox.suf.purs.gov.rs/Help/view/167305760/%D0%95%D0%A1%D0%98%D0%A0-%D0%A3%D0%BF%D0%B8%D1%82%D0%BD%D0%B8%D0%BA-%2D-%D0%BB%D0%B8%D1%81%D1%82%D0%B0-%D0%B7%D0%B0-%D1%81%D0%B0%D0%BC%D0%BE%D0%BF%D1%80%D0%BE%D1%86%D0%B5%D0%BD%D1%83/sr-Cyrl-RS (preuzeto 2026-12-25)

> „након чега нема обавезу даљег чувања података о издатим фискалним рачунима у интерној меморији електронског фискалног уређаја.“
> — PURS, Najčešća pitanja, Ostalo, 1, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

### PU-14 Server van Srbije
**Status:** nije rešeno dokumentacijom

Nijedan pročitan izvor ne govori o lokaciji servera. Videti i propise o zaštiti podataka o ličnosti (van opsega ove provere). (*)

### PU-15 Samo elektronski račun; PDF i A4
**Status:** Delimično

Da, **uz saglasnost kupca**. Obveznik koji prodaje isključivo preko interneta izdaje elektronski. Elektronski račun umesto QR-a može imati hiperlink za proveru. A4 je ponuđen format štampe. QR na računu je 40x40 do 50x50 mm. Posebni uslovi za PDF nisu nađeni.

> „Обвезник фискализације може фискални рачун доставити електронским путем, искључиво уз сагласност купца добара, односно корисника услуге.“
> — PURS, Najčešća pitanja, Izgled računa, 11, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

> „У случају да се рачун доставља као електронски документ, QR код се замењује URL-ом у хиперлинк формату.“
> — TAP pomoć, „ЕСИР Упитник - листа за самопроцену“, https://tap.sandbox.suf.purs.gov.rs/Help/view/167305760/%D0%95%D0%A1%D0%98%D0%A0-%D0%A3%D0%BF%D0%B8%D1%82%D0%BD%D0%B8%D0%BA-%2D-%D0%BB%D0%B8%D1%81%D1%82%D0%B0-%D0%B7%D0%B0-%D1%81%D0%B0%D0%BC%D0%BE%D0%BF%D1%80%D0%BE%D1%86%D0%B5%D0%BD%D1%83/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-16 Timeout i provera po RequestId
**Status:** Delimično

Čitanje po `RequestId` je dokumentovan način kada POS ne dobije odgovor; nepoznat zahtev vraća `null`. Izvor ne kaže da je jedini, ni posle koliko vremena je `null` pouzdan. Stranica je opšta TaxCore dokumentacija, pretežno o E-SDC.

> „It is used in case POS did not get a response from E-SDC after the Create Invoice service was invoked.“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Get Last Signed Invoice“, https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Last-Signed-Invoice/en-US (preuzeto 2026-12-25)

> „If found, the same response structure as the response model for the Create Invoice service. If not found, null is returned.“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Get Last Signed Invoice“, https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Last-Signed-Invoice/en-US (preuzeto 2026-12-25)

### PU-17 Odstupanje sata
**Status:** nije rešeno dokumentacijom

Nađena su samo pravila o satu E-SDC (L-PFR). Za ESIR prema V-PFR-u nema dozvoljenog odstupanja. Zaključak: zvanično vreme računa je PFR vreme.

### PU-18 Izmena 80/26
**Status:** nije rešeno dokumentacijom

Tekst izmene nije pročitan (videti odeljak na kraju).

### PU-19 Uzorci sa sandbox-a
**Status:** Rešeno

Slike računa (.jpg, .jpeg, .gif, .png) sa čitljivim QR kodom i PFR brojem, otpremaju se u prijavi. Za Napredni (upitnik, P1–P15): PP, PR, KP, KR, RP, RR, OP, OR, AP, AR sa ID kupca; PP, KP, RP, OP, AP bez ID kupca. Uslovi: najmanje jedan PP koji zatvara AP; AP sa ESIR vremenom bar dan ispred PFR vremena; GTIN; opciono polje kupca; svi načini plaćanja; više poreskih oznaka; test zaokruživanja; bar po jedan potpisan L-PFR-om (osim daljinske trgovine) i V-PFR-om ako se podržava.

> „Рачуни се отпремају као слике у формату .jpg, .jpeg, .gif, или .png.“
> — TAP pomoć, „Примери рачуна са ЕСИР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D1%80%D0%B8%D0%BC%D0%B5%D1%80%D0%B8-%D1%80%D0%B0%D1%87%D1%83%D0%BD%D0%B0-%D1%81%D0%B0-%D0%95%D0%A1%D0%98%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „У случају да добављач не развија ЕСИР који је за даљинску трговину он мора да потпише минимум један рачун Л-ПФРом.“
> — TAP pomoć, „Ручно тестирање ЕСИР производа“, https://tap.sandbox.suf.purs.gov.rs/Help/view/315073598/%D0%A0%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5-%D0%95%D0%A1%D0%98%D0%A0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-20 Predmeti za ručno testiranje cloud ESIR-a
**Status:** Delimično

Poglavlje pita da li možete dostaviti opremu i potrošni materijal. Nijedno pitanje nije obavezno. Spisak stavki je na slici, koju nismo analizirali. PU može tražiti pristup informacijama i opremi. Za cloud nema posebnog pravila.

> „Ниједно питање није обавезно. Изаберите Да само ако можете доставити наведене артикле.“
> — TAP pomoć, „Потребно за ручно тестирање“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D0%BE%D1%82%D1%80%D0%B5%D0%B1%D0%BD%D0%BE-%D0%B7%D0%B0-%D1%80%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5/sr-Cyrl-RS (preuzeto 2026-12-25)

> „добављач ЕСИР-а и/или Л-ПФР-а мора Пореској управи омогућити приступ информацијама и опреми ако је неопходно“
> — TAP pomoć, „Процес одобравања“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9F%D1%80%D0%BE%D1%86%D0%B5%D1%81-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B0%D0%B2%D0%B0%D1%9A%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-21 L-PFR za Napredni koji koriste i kase u radnji
**Status:** Rešeno

**Ne može samo V-PFR.** ESIR mora moći da radi sa L-PFR-om, osim za internet prodavnicu (daljinska trgovina). Uz to obveznik u maloprodaji mora imati bar jedan L-PFR po prodajnom objektu. Za uzorak je potreban bar jedan račun potpisan L-PFR-om. Zaključak: Razvojni L-PFR je dovoljan, jer je namenjen i odobravanju. **Ovo menja plan „V-PFR prvo“ ako kase ulaze u prvo odobrenje.**

> „Сваки ЕСИР производ мора имати могућност рада са Л-ПФР сервисом, осим у случају интернет продавнице.“
> — TAP pomoć, „Подржани типови ПФР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D0%BE%D0%B4%D1%80%D0%B6%D0%B0%D0%BD%D0%B8-%D1%82%D0%B8%D0%BF%D0%BE%D0%B2%D0%B8-%D0%9F%D0%A4%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „док у малопродаји у објекту има могућност да користи виртуелни ПФР уз обавезу да има минимално један ЛПФР по продајном објекту.“
> — PURS, Najčešća pitanja, Procesor fiskalnih računa, 2, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

> „користи се за развој, тестирање и одобрење ЕСИР производа.“
> — TAP pomoć, „Развојни ЛПФР“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1599492335/%D0%A0%D0%B0%D0%B7%D0%B2%D0%BE%D1%98%D0%BD%D0%B8-%D0%9B%D0%9F%D0%A4%D0%A0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-22 Pametna kartica za V-PFR
**Status:** Rešeno

Nije obavezna. Upitnik nudi karticu i fajl kao odvojene opcije; kada se izabere bar jedna, ostale su opcione. Zaključak: fajl sertifikat je dovoljan za V-PFR deo (L-PFR po PU-21 ostaje obavezan).

> „Међутим, када изаберете барем једну опцију и сачувате одговоре, остале постају опционе (сива боја).“
> — TAP pomoć, „Подржани типови ПФР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D0%BE%D0%B4%D1%80%D0%B6%D0%B0%D0%BD%D0%B8-%D1%82%D0%B8%D0%BF%D0%BE%D0%B2%D0%B8-%D0%9F%D0%A4%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

## B. Mejl 01, 12 stavki

| Mejl | Veza | Status | Kratko | Da li slati |
|---|---|---|---|---|
| M-1 L-PFR i uzorak | PU-21 | Rešeno | L-PFR obavezan; uzorak Razvojnim L-PFR-om (zaključak) | Ne |
| M-2 pametna kartica | PU-22 | Rešeno | Nije obavezna | Ne |
| M-3 aplikacija treće firme | PU-02, PU-03 | nije rešeno dokumentacijom | | Da (posle propisa) |
| M-4 novo odobrenje | PU-04 | Delimično | Funkcionalnost ili izgled | Samo konkretni slučajevi |
| M-5 polje za ESIR broj | novo | Delimično | `invoiceNumber`, vidi ispod | Po želji, kao potvrda |
| M-6 čuvanje .pfx | PU-09 | nije rešeno dokumentacijom | | Da (posle propisa) |
| M-7 čuvanje, server u EU | PU-13, PU-14 | Delimično | Žurnal 30 dana; lokacija otvorena | Da, rok, oblik i lokacija |
| M-8 samo elektronski račun | PU-15 | Rešeno | Da, uz saglasnost kupca | Ne |
| M-9 timeout | PU-16 | Delimično | Čitanje po RequestId je dokumentovano | Samo „posle koliko vremena“ |
| M-10 izmena 80/26 | PU-18 | nije rešeno dokumentacijom | | Prvo pročitati glasnik, ne pitati |
| M-11 verzija uputstva | novo | nije rešeno dokumentacijom | | Da |
| M-12 presek stanja, podeljeno plaćanje | novo | Delimično | vidi ispod | Samo presek stanja i neslaganje |

### M-5 U koje polje ide ESIR broj
**Status:** Delimično

Polje zahteva je `invoiceNumber`: broj iz POS-a ili verzija akreditovanog POS-a. Stranica je opšta (ne samo za Srbiju), a sr stranice ne imenuju polje. Format vrednosti je iz PU-05.

> „Invoice number generated by a POS or the software version of the accredited POS.“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Create Invoice“, https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Create-Invoice/en-US (preuzeto 2026-12-25)

### M-11 Važeća verzija Tehničkog uputstva i istorija izmena
**Status:** nije rešeno dokumentacijom

TAP stranica nema broj verzije ni datum, a „Измене упутства“ nema istoriju. FAQ pominje verziju 1.13 u starijem odgovoru; ne znamo da li je važeća.

> „налази се Техничко упутство за административни и технички преглед функционалности ЕСИР-а или Л-ПФР-а, верзија 1.13.“
> — PURS, Najčešća pitanja, Izgled računa, 20, https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html (preuzeto 2026-12-25)

### M-12 Presek stanja i podeljeno plaćanje
**Status:** Delimično

**Presek stanja:** obavezan „zavisno od jurisdikcije“; za Srbiju nije rečeno: nije rešeno dokumentacijom. **Podeljeno plaćanje:** upitnik ga vodi kao opciono, ali ručni test ga sadrži, a uzorci traže račun sa svim načinima plaćanja. Zaključak: implementirati ga.

> „У зависности од захтева пореске јурисдикције, ЕСИР мора бити у стању да прикаже Извештај о евидентираном промету (пресек стања)“
> — TAP pomoć, „Ручно тестирање ЕСИР производа“, https://tap.sandbox.suf.purs.gov.rs/Help/view/315073598/%D0%A0%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5-%D0%95%D0%A1%D0%98%D0%A0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Опционо – ЕСИР шаље листу, исти тип или износ плаћања може да се појави више пута на једној листи ако је неопходно“
> — TAP pomoć, „ЕСИР Упитник - листа за самопроцену“, https://tap.sandbox.suf.purs.gov.rs/Help/view/167305760/%D0%95%D0%A1%D0%98%D0%A0-%D0%A3%D0%BF%D0%B8%D1%82%D0%BD%D0%B8%D0%BA-%2D-%D0%BB%D0%B8%D1%81%D1%82%D0%B0-%D0%B7%D0%B0-%D1%81%D0%B0%D0%BC%D0%BE%D0%BF%D1%80%D0%BE%D1%86%D0%B5%D0%BD%D1%83/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Доставити минимум један рачун са свим начинима плаћања.“
> — TAP pomoć, „Ручно тестирање ЕСИР производа“, https://tap.sandbox.suf.purs.gov.rs/Help/view/315073598/%D0%A0%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5-%D0%95%D0%A1%D0%98%D0%A0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

## Šta je izmena 80/26 promenila

**Nije rešeno dokumentacijom.** Izmenjeni članovi i datumi primene nisu utvrđeni, jer tekst izmene i prečišćen tekst zakona nisu bili dostupni. Potvrđeno je samo da izmena postoji:

> „(„Службени гласник РС“, бр. 153/20, 96/21, 138/22, 80/26)“
> — PURS, Zakon o fiskalizaciji, https://www.purs.gov.rs/eFiskalizacija/zakoni/7775/zakon-o-fiskalizaciji.html (preuzeto 2026-12-25)

- U pročitanim TAP stranicama i PURS FAQ-u 80/26 se ne pominje. TAP uputstvo navodi samo 153/20.
- Sledeći korak: pročitati „Sl. glasnik RS“ br. 80/26 (izmene Zakona o fiskalizaciji i njegove prelazne i završne odredbe), pa dopuniti ovaj odeljak.
