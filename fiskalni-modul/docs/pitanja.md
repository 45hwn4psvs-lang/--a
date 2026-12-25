# Pitanja za PU i za dobavljača PFR-a

Slati na budiefiskalizovan@purs.gov.rs. Jedno pitanje = jedan broj, da odgovor može da se citira u ADR-u.
Odgovor upisati ovde: datum, broj predmeta ako ga ima, kratak citat.

## A. Poreska uprava

### Odobrenje i razred
- **PU-01** Planiramo ESIR kao cloud servis sa javnim REST API-jem: jedan proizvod izdaje račune za više obveznika (više PIB-ova), preko V-PFR-a, a pozivaju ga klijentske aplikacije (POS, web prodavnica). Da li je za to ispravna vrsta odobrenja „Prenosivo (Napredni)“?
- **PU-02** Ako klijentska aplikacija (u našem slučaju eMost) samo šalje stavke i plaćanja, a ESIR sastavlja zahtev, prikazuje i štampa račun, da li klijentska aplikacija mora da prođe odobrenje, ili samo ESIR?
- **PU-03** Ako klijentska aplikacija sama prikazuje ili štampa fiskalni račun (žurnal i QR koje vrati ESIR), da li to prikazivanje mora biti deo odobrenog ESIR-a?
- **PU-04** Koje promene traže novo odobrenje osim promene izgleda računa? Konkretno: promena API-ja, nova klijentska integracija, promena infrastrukture, dodavanje L-PFR-a, ispravka greške bez uticaja na račun.
- **PU-05** Kako se označava verzija u registru, i da li ESIR mora da prikazuje svoju verziju (na računu, u API-ju ili u aplikaciji)?
- **PU-06** Da li je za podnošenje zahteva potrebna taksa ili naknada, i koliko? Koliko u proseku traje postupak od podnošenja do rešenja?

### Podnosilac
- **PU-07** Ako dobavljač ESIR-a (naša firma) razvija i hostuje servis, a obveznik koristi ESIR kroz aplikaciju treće firme (eMost), ko podnosi zahtev za odobrenje i čije se ime upisuje u registar?
- **PU-08** Da li odobreni ESIR sme da se koristi kod obveznika pre nego što dobavljač dobije rešenje, na primer u pilotu? Mi pretpostavljamo da ne sme, osim računa za obuku na sandbox-u.

### Bezbednosni element i sertifikati
- **PU-09** Da li ESIR koji radi kao cloud servis sme da čuva i koristi .pfx sertifikat obveznika za V-PFR u njegovo ime? Ako sme, koji su uslovi: ugovor ili ovlašćenje, način čuvanja, ko odgovara za zloupotrebu?
- **PU-10** Da li jedan .pfx (jedan bezbednosni element) sme da koristi više prodajnih mesta ili kasa istog poslovnog prostora istovremeno? Koja su ograničenja (limit bezbednosnog elementa)?
- **PU-11** Šta ESIR mora da uradi kada sertifikat obveznika istekne ili bude opozvan usred rada?
- **PU-12** Lozinka i PAK našeg glavnog sertifikata za dobavljače su izloženi (sandbox). Da li možemo da dobijemo novi glavni sertifikat ili opoziv postojećeg pre podnošenja zahteva za odobrenje?

### Čuvanje i podaci
- **PU-13** Koliko dugo ESIR mora da čuva izdate račune i žurnal, u kom obliku i gde? Da li to važi i kada V-PFR već čuva račun?
- **PU-14** Da li sme ESIR da čuva podatke na serveru van Srbije (na primer AWS region EU)?
- **PU-15** Da li sme kupcu da se dostavi samo elektronski račun (mejl, PDF ili link) bez štampanja, i koji su uslovi za PDF i A4 izgled?

### Rad i greške
- **PU-16** Koje je pravilo kada ESIR ne dobije odgovor od V-PFR-a (timeout)? Da li je provera po `RequestId` jedini dozvoljeni način da se utvrdi da li je račun izdat pre ponovnog slanja?
- **PU-17** Koje odstupanje sata između ESIR-a i V-PFR-a je dozvoljeno, i šta se dešava van tog odstupanja?
- **PU-18** Šta se u zakonu promenilo izmenom „Sl. glasnik RS“ br. 80/26 što utiče na ESIR i na već odobrene proizvode? Do kog roka mora da se uskladi?

### Testiranje
- **PU-19** Koje račune tačno moramo izdati na sandbox-u kao dokaz u zahtevu, i u kom obliku se predaju (izveštaj, snimci ekrana, žurnal)?
- **PU-20** Za cloud ESIR bez sopstvenog hardvera, šta PU očekuje u delu „Predmeti potrebni za ručno testiranje“: pristup test nalogu, štampač ili nešto drugo?

### PFR (dodato posle čitanja upitnika)
- **PU-21** Upitnik kaže: „Сваки ЕСИР производ мора имати могућност рада са Л-ПФР сервисом, осим у случају интернет продавнице.“ Da li ESIR razreda Napredni sme da bude odobren samo za V-PFR (fajl sertifikat) ako ga koriste i internet prodavnice i kase u radnji? Ako ne sme, da li je dovoljno da uzorak bude potpisan Razvojnim L-PFR-om sa sandbox-a?
- **PU-22** Da li je za cloud ESIR obavezna podrška za V-PFR sa pametnom karticom, ili je dovoljan fajl sertifikat?

Dodatnih 30 pitanja o neslaganjima u dokumentaciji (Q-01…Q-30) nalazi se u `requirements-raw.md`. Pre slanja ih spojiti sa ovim spiskom i izbaciti duplikate.

## B. Dobavljač PFR-a

Pretpostavka: V-PFR vodi Poreska uprava (sistem TaxCore), pa su pitanja o V-PFR-u u delu A. Povelja kaže „PFR drugog dobavljača“. Ako se to odnosi na L-PFR drugog dobavljača, važe pitanja ispod. **UNVERIFIED** dok vlasnik ne potvrdi.

- **PF-01** Da li vaš L-PFR ima isti API kao V-PFR (v3: status, invoices, čitanje po RequestId)? Ako nema, u čemu se razlikuje?
- **PF-02** Da li postoji test L-PFR ili emulator za dobavljače ESIR-a, i pod kojim uslovima (licenca, cena, rok)?
- **PF-03** Kako L-PFR prijavljuje da je izdao račun ako se veza prekine posle potpisivanja?
- **PF-04** Da li L-PFR može da služi više ESIR instanci i više obveznika?
- **PF-05** Kakvi su uslovi korišćenja vaše dokumentacije i sandbox-a za razvoj tuđeg ESIR-a?

## C. Interno (eMost)

- **EM-01** Koji fiskalni API eMost danas koristi i kako ga poziva? Pitanje je poslato e-most sesiji 2026-12-25, odgovor se čeka.
