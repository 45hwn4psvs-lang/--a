# Odgovori iz propisa i zvanične dokumentacije (PU-01..PU-22 i mejl 01)

Datum preuzimanja svih izvora: 2026-12-25. Statusi: **Rešeno** (izvor kaže direktno), **Delimično** (deo pitanja ostaje), **nije rešeno dokumentacijom**. „Zaključak“ označava naše tumačenje, ne tekst izvora.

## Pročitani propisi

Zakon o fiskalizaciji (prečišćen tekst sa 80/26), izmena 80/26 iz glasnika, Uredba o registru elemenata EFU, pravilnici o bezbednosnom elementu, o internoj memoriji i o vrstama fiskalnih računa. Izvor: Pravno-informacioni sistem (tekst učitan sa poddomena `reg.` i `slgl.`). Tehnički vodič nismo našli kao zaseban tekst; koristimo TAP stranice. Kod neslaganja propis je jači od TAP pomoći i FAQ-a.

## A. PU-01..PU-22

### PU-01 Vrsta odobrenja
**Status:** Rešeno

Prenosivo je za proizvod koji se prodaje obveznicima. Napredni izdaje sve vrste računa. Cloud je predviđen način instalacije. Zaključak: „Prenosivo (Napredni)“ je ispravno i za više PIB-ova. U PURS registru postoje javni fiskalni API proizvodi u tom razredu (pregled u `registar.md`).

> „подносилац захтева планира да продаје свој производ пореским обвезницима (т.ј. да „пренесе” одобрење својим купцима)“
> — TAP pomoć, „Детаљи апликанта“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%94%D0%B5%D1%82%D0%B0%D1%99%D0%B8-%D0%B0%D0%BF%D0%BB%D0%B8%D0%BA%D0%B0%D0%BD%D1%82%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Путем интернета (клауд сервис), и“
> — TAP pomoć, „Инсталација ЕСИР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%98%D0%BD%D1%81%D1%82%D0%B0%D0%BB%D0%B0%D1%86%D0%B8%D1%98%D0%B0-%D0%95%D0%A1%D0%98%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-02 Da li klijentska aplikacija (samo šalje stavke) mora na odobrenje
**Status:** Delimično

Zakon i Uredba definišu ESIR po funkciji: tu obveznik unosi promet i odatle se izdaje račun; osnovna funkcija je generisanje i izdavanje računa. Uredba kao jedan oblik navodi ESIR objedinjen sa ERP softverom. Nema izričitog pravila za aplikaciju treće firme koja samo šalje stavke. Zaključak: ako se u eMost unosi promet, postoji rizik da se i on smatra delom ESIR-a.

> „у који обвезник фискализације уноси податке о промету и из којег се издаје фискални рачун;“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 2 tač. 5, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

> „мешаног хардверског и софтверског ЕСИР-а који је обједињен у оквиру софтвера за планирање ресурса“
> — Uredba o registru elemenata EFU (32/21), čl. 6 st. 1 tač. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

### PU-03 Klijentska aplikacija prikazuje ili štampa žurnal i QR
**Status:** Delimično

Izdavanje računa je osnovna funkcija ESIR-a, a ESIR mora biti odobren. Zaključak: aplikacija koja štampa ili prikazuje račun kupcu verovatno obavlja funkciju ESIR-a i treba da bude obuhvaćena odobrenjem (sopstvenim ili našim). Izvor ne govori izričito o prikazu neizmenjenog žurnala u tuđoj aplikaciji.

> „а његова основна функција је генерисање и издавање фискалних рачуна у штампаној форми.“
> — Uredba o registru elemenata EFU (32/21), čl. 5 st. 1, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

> „чија је употреба одобрена од стране Пореске управе.“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 6 st. 1, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

### PU-04 Koje promene traže novo odobrenje
**Status:** Delimično

Uredba je šira od TAP pomoći: **promena na odobrenom elementu** traži nov zahtev za svaki element na koji utiče. TAP pominje promene funkcionalnosti ili izgleda računa. Zaključak: treba se držati Uredbe; nova verzija ESIR softvera (i ispravka greške, i L-PFR, i promena API-ja ESIR-a) znači nov zahtev. **Otvoreno:** da li su promena infrastrukture i nova klijentska integracija bez izmene ESIR-a „promena na elementu“.

> „дужно је да поднесе нов захтев из члана 8. став 1. ове уредбе“
> — Uredba o registru elemenata EFU (32/21), čl. 9, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

> „Промене које се врше на производу, а које мењају функционалност или изглед достављених рачуна морају бити пријављене“
> — TAP pomoć, „Промена на производу за кога је одобрење издато“, https://tap.sandbox.suf.purs.gov.rs/Help/view/143523649/%D0%9F%D1%80%D0%BE%D0%BC%D0%B5%D0%BD%D0%B0-%D0%BD%D0%B0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D1%83-%D0%B7%D0%B0-%D0%BA%D0%BE%D0%B3%D0%B0-%D1%98%D0%B5-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B5%D1%9A%D0%B5-%D0%B8%D0%B7%D0%B4%D0%B0%D1%82%D0%BE/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-05 Oznaka verzije i prikaz
**Status:** Rešeno

ESIR broj je IB odobrenja i softverska verzija, npr. `157/1.0`. Obavezan je na svim računima. Softverski proizvod mora imati lako dostupne podatke o proizvođaču, serijskom broju i verziji (npr. ekran „O programu“). Za API zahtev videti stavku M-5.

> „ЕСИР број представља комбинацију идентификационог броја (ИБ) одобрења тог ЕСИР производа и његове софтверске верзије, раздвојених косом цртом.“
> — TAP pomoć, „ЕСИР број“, https://tap.sandbox.suf.purs.gov.rs/Help/view/387096995/%D0%95%D0%A1%D0%98%D0%A0-%D0%B1%D1%80%D0%BE%D1%98/sr-Cyrl-RS (preuzeto 2026-12-25)

> „У Случају да је ЕСИР софтверски производ, мора да има лако приступачне информације: Произвођач, Серијски број, верзија софтвера“
> — TAP pomoć, „ЕСИР Упитник - листа за самопроцену“, https://tap.sandbox.suf.purs.gov.rs/Help/view/167305760/%D0%95%D0%A1%D0%98%D0%A0-%D0%A3%D0%BF%D0%B8%D1%82%D0%BD%D0%B8%D0%BA-%2D-%D0%BB%D0%B8%D1%81%D1%82%D0%B0-%D0%B7%D0%B0-%D1%81%D0%B0%D0%BC%D0%BE%D0%BF%D1%80%D0%BE%D1%86%D0%B5%D0%BD%D1%83/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-06 Taksa i trajanje
**Status:** Delimično

Uredba daje rok od 15 dana od podnošenja zahteva i ne pominje taksu. **Taksa: nije rešeno** (zakon koji uređuje administrativne takse nismo proveravali). Trajanje tehničkog pregleda pre zahteva nije propisano u pročitanim aktima.

> „решењем одлучује о захтеву у року од 15 дана од дана подношења захтева“
> — Uredba o registru elemenata EFU (32/21), čl. 8 st. 5, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

> „Тог момента добављач добија могућност подношења захтева за одобрење од кога почиње да тече законски рок Пореске управе од 15 дана за издавање решења.“
> — TAP pomoć, „Процес одобравања“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9F%D1%80%D0%BE%D1%86%D0%B5%D1%81-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B0%D0%B2%D0%B0%D1%9A%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-07 Ko podnosi zahtev
**Status:** Rešeno

Zahtev podnosi dobavljač koji obvezniku isporučuje rešenje: naša firma. Ona je nosilac odobrenja. Mora biti pravno lice sa PIB-om ili preduzetnik registrovan u Srbiji. Zaključak: eMost ne podnosi zahtev samo zato što koristi ESIR (videti PU-02).

> „добављач електронског фискалног уређаја је резидентно правно лице, односно предузетник, коме је додељен ПИБ“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 2 tač. 8, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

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

Pravilnik dozvoljava oblik zaštićenog fajla, vezuje element za obveznika i prostor i zabranjuje korišćenje neovlašćenom licu. Ne kaže da li i kako obveznik može ovlastiti dobavljača, kako se fajl čuva i ko odgovara prema dobavljaču. Zaključak: tražiti pisano ovlašćenje, ali to pitanje ostaje za PU.

> „и не може да се користи од стране неовлашћеног лица, у другом пословном простору и пословној просторији“
> — Pravilnik o bezbednosnom elementu (31/21, 96/21), čl. 2 st. 3, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/2/reg (preuzeto 2026-12-25)

> „заштићени фајл у одговарајућем формату (нпр. pfx – personal exchange format).“
> — Pravilnik o bezbednosnom elementu (31/21, 96/21), čl. 4, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/2/reg (preuzeto 2026-12-25)

### PU-10 Jedan .pfx za više kasa; limit
**Status:** Delimično

Uputstvo za ESF preporučuje („требало би“) poseban dodatni element za svaki L-PFR i svaki ESIR koji radi preko V-PFR-a. Element je vezan za jedan poslovni prostor. Limit neočitanog iznosa postavlja se samo na pametnoj kartici. **Otvoreno:** da li jedna cloud ESIR instanca sme istim .pfx-om da opslužuje više kasa istog prostora; propisi to ne uređuju.

> „Безбедносни елемент је персонализован за обвезника фискализације, за конкретан пословни простор и пословну просторију“
> — Pravilnik o bezbednosnom elementu (31/21, 96/21), čl. 2 st. 3, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/2/reg (preuzeto 2026-12-25)

> „требало би да затражите додатне безбедносне елементе за сваки Л-ПФР или ЕСИР који ради са В-ПФР-ом.“
> — TAP pomoć, „Захтевање додатних безбедносних елемената“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1172941471/%D0%97%D0%B0%D1%85%D1%82%D0%B5%D0%B2%D0%B0%D1%9A%D0%B5-%D0%B4%D0%BE%D0%B4%D0%B0%D1%82%D0%BD%D0%B8%D1%85-%D0%B1%D0%B5%D0%B7%D0%B1%D0%B5%D0%B4%D0%BD%D0%BE%D1%81%D0%BD%D0%B8%D1%85-%D0%B5%D0%BB%D0%B5%D0%BC%D0%B5%D0%BD%D0%B0%D1%82%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „Поставља се само на безбедносном елементу у облику паметне картице.“
> — TAP pomoć, „Лимит безбедносног елемента“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1461537751/%D0%9B%D0%B8%D0%BC%D0%B8%D1%82-%D0%B1%D0%B5%D0%B7%D0%B1%D0%B5%D0%B4%D0%BD%D0%BE%D1%81%D0%BD%D0%BE%D0%B3-%D0%B5%D0%BB%D0%B5%D0%BC%D0%B5%D0%BD%D1%82%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-11 Istekao ili opozvan sertifikat
**Status:** Delimično

Istekao element se ne sme koristiti; novi se može tražiti 30 dana pre isteka. Krađa, oštećenje ili uništenje prijavljuju se u roku od 3 dana. Uredba nabraja slučajeve automatske obustave rada. Zaključak: ESIR obustavlja izdavanje za taj prostor i javlja korisniku. **Otvoreno:** greške koje V-PFR vraća i šta ESIR radi sa započetim zahtevima.

> „По истеку рока трајања електронског сертификата, безбедносни елемент се више не може користити“
> — Pravilnik o bezbednosnom elementu (31/21, 96/21), čl. 7 st. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/2/reg (preuzeto 2026-12-25)

> „дужан да у року од три дана од настанка тих околности обвести Пореску управу ради деактивације“
> — Pravilnik o bezbednosnom elementu (31/21, 96/21), čl. 8, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/2/reg (preuzeto 2026-12-25)

> „Безбедносни елемент ће, на основу команде из СУФ-а, аутоматски обуставити законити рад ПФР-а“
> — Uredba o registru elemenata EFU (32/21), čl. 4 st. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

### PU-12 Izloženi glavni sertifikat za dobavljače
**Status:** Rešeno

Da. U sandbox-u se sa glavnim sertifikatom zatraži opoziv kompromitovanog. PU tada pokreće novu registraciju, izdaje novi i stari opoziva. Uradi se sami, bez mejla. Zaključak: isti postupak pokriva i izloženu lozinku.

> „The tax authority will initiate a new registration process during which you will receive a new Developer Authentication Certificate“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Issues With Smart Card, Certificate or PIN and PAC“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1465679904/Issues-With-Smart-Card,-Certificate-or-PIN-and-PAC/en-US (preuzeto 2026-12-25)

### PU-13 Čuvanje računa i žurnala
**Status:** Delimično

Propisi: **obveznik** čuva fiskalne podatke u internoj memoriji EFU do uspešnog prenosa PU (najkasnije za 5 dana kod prekida); posle toga nema tu obavezu. Kod V-PFR-a prenos je u realnom vremenu. Format i zaštitu određuje Tehnički vodič. TAP: ESIR mora imati pretraživ žurnal za 30 dana. **Otvoreno:** rokovi po računovodstvenim i poreskim propisima, koje nismo proveravali.

> „након чега нема обавезу даљег чувања података о издатим фискалним рачунима у интерној меморији електронског фискалног уређаја.“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 8 st. 4, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

> „Форматирање и заштита фискалних података из става 1. овог члана мора бити извршено у складу са Tехничким водичем“
> — Pravilnik o čuvanju podataka u internoj memoriji (31/21, 99/21), čl. 2 st. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/4/reg (preuzeto 2026-12-25)

> „Обавезно за последњих 30 дана“
> — TAP pomoć, „ЕСИР Упитник - листа за самопроцену“, https://tap.sandbox.suf.purs.gov.rs/Help/view/167305760/%D0%95%D0%A1%D0%98%D0%A0-%D0%A3%D0%BF%D0%B8%D1%82%D0%BD%D0%B8%D0%BA-%2D-%D0%BB%D0%B8%D1%81%D1%82%D0%B0-%D0%B7%D0%B0-%D1%81%D0%B0%D0%BC%D0%BE%D0%BF%D1%80%D0%BE%D1%86%D0%B5%D0%BD%D1%83/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-14 Server van Srbije
**Status:** nije rešeno dokumentacijom

Zakon, Uredba i tri pročitana pravilnika ne propisuju lokaciju servera ESIR-a. Propisi o zaštiti podataka o ličnosti nisu provereni. Zakon traži da dobavljač bude rezidentan, što se odnosi na firmu, ne na server.

### PU-15 Samo elektronski račun; PDF i A4
**Status:** Rešeno

Pravilo: račun se izdaje u štampanoj formi. Sme da se dostavi elektronski **samo uz saglasnost kupca**. Obveznik koji prodaje isključivo preko interneta izdaje elektronski. Elektronski račun ima hiperlink za proveru; štampani QR 40x40 do 50x50 mm. Jedan primerak, na srpskom. Posebna pravila za PDF ili A4 ne postoje u pravilniku. Napomena: Uredba čl. 5 za elektronsku *formu* pominje samo internet prodaju; kasa u radnji zato treba da može da štampa.

> „Обвезник фискализације може фискални рачун из става 1. овог члана доставити електронским путем, искључиво уз сагласност купца добара“
> — Pravilnik o vrstama fiskalnih računa (31/21 i izmene), čl. 13 st. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/1/reg (preuzeto 2026-12-25)

> „фискални рачун издаје купцу добара, односно кориснику услуга у електронској форми“
> — Pravilnik o vrstama fiskalnih računa (31/21 i izmene), čl. 13 st. 3, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/ministarstva/pravilnik/2021/31/1/reg (preuzeto 2026-12-25)

> „фискални рачун се може генерисати и издати у електронској форми искључиво приликом промета на мало путем интернета.“
> — Uredba o registru elemenata EFU (32/21), čl. 5 st. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

### PU-16 Timeout i provera po RequestId
**Status:** Delimično

Čitanje po `RequestId` je dokumentovan način kada POS ne dobije odgovor; nepoznat zahtev vraća `null`. Izvor ne kaže da je jedini, ni posle koliko vremena je `null` pouzdan. Stranica je opšta TaxCore dokumentacija, pretežno o E-SDC. Zakon, Uredba i pravilnici ne pominju RequestId ni timeout.

> „It is used in case POS did not get a response from E-SDC after the Create Invoice service was invoked.“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Get Last Signed Invoice“, https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Last-Signed-Invoice/en-US (preuzeto 2026-12-25)

> „If found, the same response structure as the response model for the Create Invoice service. If not found, null is returned.“
> — TAP pomoć (EN, opšta TaxCore dokumentacija), „Get Last Signed Invoice“, https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Last-Signed-Invoice/en-US (preuzeto 2026-12-25)

### PU-17 Odstupanje sata
**Status:** nije rešeno dokumentacijom

Propisi traže tačan sat samo od PFR-a. Za ESIR prema V-PFR-u nema dozvoljenog odstupanja. Zaključak: zvanično vreme računa je PFR vreme.

> „садржи ажуран сат и календар;“
> — Uredba o registru elemenata EFU (32/21), čl. 3 tač. 4, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

### PU-18 Izmena 80/26
**Status:** Rešeno

Menja samo član 12 zakona (zabrana vršenja delatnosti obvezniku). Ne menja odredbe o ESIR-u ni odobrenju i ne daje rok za usklađivanje već odobrenih proizvoda. Na snazi od 8.9.2026. Detalji u poslednjem odeljku.

> „Овај закон ступа на снагу осмог дана од дана објављивања у „Службеном гласнику Републике Србије”.“
> — „Sl. glasnik RS“ br. 80/26 od 31.8.2026, str. 198, Zakon o izmeni i dopuni Zakona o fiskalizaciji, čl. 2, https://slgl.pravno-informacioni-sistem.rs/api/prins/viewdoc?uuid=307125b9-44fa-4a85-8ada-f72afbba76ef (preuzeto 2026-12-25)

### PU-19 Uzorci sa sandbox-a
**Status:** Rešeno

Slike računa (.jpg, .jpeg, .gif, .png) sa čitljivim QR kodom i PFR brojem, otpremaju se u prijavi. Za Napredni (upitnik, P1–P15): PP, PR, KP, KR, RP, RR, OP, OR, AP, AR sa ID kupca; PP, KP, RP, OP, AP bez ID kupca. Uslovi: najmanje jedan PP koji zatvara AP; AP sa ESIR vremenom bar dan ispred PFR vremena; GTIN; opciono polje kupca; svi načini plaćanja; više poreskih oznaka; test zaokruživanja; bar po jedan potpisan L-PFR-om (osim daljinske trgovine) i V-PFR-om ako se podržava.

> „Рачуни се отпремају као слике у формату .jpg, .jpeg, .gif, или .png.“
> — TAP pomoć, „Примери рачуна са ЕСИР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D1%80%D0%B8%D0%BC%D0%B5%D1%80%D0%B8-%D1%80%D0%B0%D1%87%D1%83%D0%BD%D0%B0-%D1%81%D0%B0-%D0%95%D0%A1%D0%98%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „У случају да добављач не развија ЕСИР који је за даљинску трговину он мора да потпише минимум један рачун Л-ПФРом.“
> — TAP pomoć, „Ручно тестирање ЕСИР производа“, https://tap.sandbox.suf.purs.gov.rs/Help/view/315073598/%D0%A0%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5-%D0%95%D0%A1%D0%98%D0%A0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

### PU-20 Predmeti za ručno testiranje cloud ESIR-a
**Status:** Delimično

Poglavlje pita da li možete dostaviti opremu i potrošni materijal. Nijedno pitanje nije obavezno. Spisak stavki je na slici, koju nismo analizirali. PU može tražiti pristup informacijama i opremi. Za cloud nema posebnog pravila. Uredba samo obavezuje PU da obezbedi test okruženje i alate.

> „Ниједно питање није обавезно. Изаберите Да само ако можете доставити наведене артикле.“
> — TAP pomoć, „Потребно за ручно тестирање“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D0%BE%D1%82%D1%80%D0%B5%D0%B1%D0%BD%D0%BE-%D0%B7%D0%B0-%D1%80%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5/sr-Cyrl-RS (preuzeto 2026-12-25)

> „добављач ЕСИР-а и/или Л-ПФР-а мора Пореској управи омогућити приступ информацијама и опреми ако је неопходно“
> — TAP pomoć, „Процес одобравања“, https://tap.sandbox.suf.purs.gov.rs/Help/view/454320695/%D0%9F%D1%80%D0%BE%D1%86%D0%B5%D1%81-%D0%BE%D0%B4%D0%BE%D0%B1%D1%80%D0%B0%D0%B2%D0%B0%D1%9A%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „обезбеди и одржава тестно окружење, као и алате неопходне да би се извршило квалитативно и функционално испитивање“
> — Uredba o registru elemenata EFU (32/21), čl. 12 tač. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/vlada/uredba/2021/32/4/reg (preuzeto 2026-12-25)

### PU-21 L-PFR za Napredni koji koriste i kase u radnji
**Status:** Rešeno

**Ne može samo V-PFR.** ESIR mora moći da radi sa L-PFR-om, osim za internet prodavnicu (daljinska trgovina). Uz to obveznik u maloprodaji mora imati bar jedan L-PFR po prodajnom objektu. Za uzorak je potreban bar jedan račun potpisan L-PFR-om. Zaključak: Razvojni L-PFR je dovoljan, jer je namenjen i odobravanju. Zakon čl. 6 st. 4 izuzima i obveznika koji prodaje sopstvena korišćena pokretna sredstva isključivo preko interneta. **Ovo menja plan „V-PFR prvo“ ako kase ulaze u prvo odobrenje.**

> „Сваки ЕСИР производ мора имати могућност рада са Л-ПФР сервисом, осим у случају интернет продавнице.“
> — TAP pomoć, „Подржани типови ПФР-а“, https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D0%BE%D0%B4%D1%80%D0%B6%D0%B0%D0%BD%D0%B8-%D1%82%D0%B8%D0%BF%D0%BE%D0%B2%D0%B8-%D0%9F%D0%A4%D0%A0%2D%D0%B0/sr-Cyrl-RS (preuzeto 2026-12-25)

> „обезбеди несметан рад и најмање један електронски фискални уређај из става 3. тачка 1) овог члана.“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 6 st. 4, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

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
| M-3 aplikacija treće firme | PU-02, PU-03 | Delimično | Definicija ESIR-a po funkciji | Da, konkretan slučaj |
| M-4 novo odobrenje | PU-04 | Delimično | Svaka promena na elementu (Uredba čl. 9) | Samo infrastruktura i integracije |
| M-5 polje za ESIR broj | novo | Delimično | `invoiceNumber`, vidi ispod | Po želji, kao potvrda |
| M-6 čuvanje .pfx | PU-09 | nije rešeno dokumentacijom | Propisi ne uređuju poveravanje | Da |
| M-7 čuvanje, server u EU | PU-13, PU-14 | Delimično | Do prenosa PU; žurnal 30 dana; lokacija otvorena | Samo lokacija |
| M-8 samo elektronski račun | PU-15 | Rešeno | Da, uz saglasnost kupca | Ne |
| M-9 timeout | PU-16 | Delimično | Čitanje po RequestId je dokumentovano | Samo „posle koliko vremena“ |
| M-10 izmena 80/26 | PU-18 | Rešeno | Samo čl. 12 | Ne |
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

Objavljena u „Sl. glasnik RS“ br. 80 od 31. avgusta 2026. Ima dva člana. Poređenje prečišćenih tekstova pre i posle izmene pokazuje istu stvar: menja se samo **član 12** (mera zabrane vršenja delatnosti).

| Odredba | Promena |
|---|---|
| čl. 12 st. 5 (zamenjen) | Tač. 1: izuzetak za manifestacije, ranije već postojao (zabrana traje koliko manifestacija). Tač. 2 (nova): zabrana od godinu dana za izdat račun sa lažnim ili pogrešno usmerenim QR kodom ili naknadno izmenjen dokument. |
| čl. 12 st. 6 (nov) | Mera iz st. 5 izriče se odmah. |

**Stupanje na snagu:** osmog dana od objavljivanja. Zaključak (naš račun): 8. septembar 2026. Odloženog roka primene i prelaznih odredbi nema.

> „у члану 12. став 5. мења се и гласи:“
> — „Sl. glasnik RS“ br. 80/26 od 31.8.2026, str. 198, Zakon o izmeni i dopuni Zakona o fiskalizaciji, čl. 1, https://slgl.pravno-informacioni-sistem.rs/api/prins/viewdoc?uuid=307125b9-44fa-4a85-8ada-f72afbba76ef (preuzeto 2026-12-25)

> „за који се верификацијом утврди да није генерисан путем система електронске фискализације Пореске управе“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 12 st. 5 tač. 2, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

> „Мера забране вршења делатности обвезнику из става 5. овог члана изриче се одмах.“
> — Zakon o fiskalizaciji (prečišćen tekst, 153/20, 96/21, 138/22, 80/26), čl. 12 st. 6, https://pravno-informacioni-sistem.rs/eli/rep/sgrs/skupstina/zakon/2020/153/2/reg (preuzeto 2026-12-25)

> „Овај закон ступа на снагу осмог дана од дана објављивања у „Службеном гласнику Републике Србије”.“
> — „Sl. glasnik RS“ br. 80/26 od 31.8.2026, str. 198, Zakon o izmeni i dopuni Zakona o fiskalizaciji, čl. 2, https://slgl.pravno-informacioni-sistem.rs/api/prins/viewdoc?uuid=307125b9-44fa-4a85-8ada-f72afbba76ef (preuzeto 2026-12-25)

**Uticaj na ESIR (zaključak):** nema novih tehničkih zahteva ni usklađivanja odobrenih proizvoda. Rizik je na obvezniku: ESIR ne sme da štampa QR koji nije vratio PFR, niti da menja ili kombinuje žurnal. To posebno važi za klijentske aplikacije koje prikazuju račun (PU-03).
