# Mejl 01: pitanja Poreskoj upravi pre predaje zahteva

- **Status:** nacrt. Ne šalje se bez potvrde vlasnika.
- **Za:** budiefiskalizovan@purs.gov.rs
- **Naslov:** Pitanja dobavljača ESIR-a pre podnošenja zahteva za odobrenje (cloud ESIR, razred Napredni)

---

Poštovani,

registrovani smo kao dobavljač na Razvojnom okruženju za dobavljače i razvijamo ESIR razreda Napredni, sa prenosivim odobrenjem. ESIR radi kao cloud servis sa REST API-jem. Račune izdaje preko V-PFR-a (fajl sertifikat), a pozivaju ga klijentske aplikacije: web prodavnice i kase u radnji. Pre podnošenja zahteva molimo da nam potvrdite sledeće:

**Odobrenje i obuhvat**
1. Upitnik kaže: „Сваки ЕСИР производ мора имати могућност рада са Л-ПФР сервисом, осим у случају интернет продавнице.“ Da li ESIR koji koriste i internet prodavnice i kase u radnji mora da podrži L-PFR? Ako mora, da li je za uzorak dovoljan račun potpisan Razvojnim L-PFR-om sa sandbox okruženja?
2. Da li je za cloud ESIR obavezna podrška za V-PFR sa pametnom karticom, ili je dovoljan fajl sertifikat?
3. Ako klijentska aplikacija druge firme samo šalje stavke i plaćanja našem ESIR-u, a prikazuje ili štampa žurnal i QR kod koji ESIR vrati, da li i ta aplikacija mora da prođe odobrenje?
4. Koje promene, osim promene izgleda fiskalnog računa, traže novo odobrenje? Na primer: promena API-ja, nova klijentska integracija, promena infrastrukture ili ispravka greške bez uticaja na račun.
5. U koje polje zahteva prema V-PFR-u se upisuje ESIR broj (IB odobrenja i verzija)?

**Bezbednosni element i podaci**
6. Da li cloud ESIR sme da čuva i koristi .pfx sertifikat obveznika za V-PFR u njegovo ime? Ako sme, pod kojim uslovima (ugovor ili ovlašćenje, način čuvanja)?
7. Koliko dugo ESIR mora da čuva izdate račune i žurnal, i da li podaci smeju da se čuvaju na serveru u EU van Srbije?
8. Da li kupcu sme da se dostavi samo elektronski račun (mejl ili PDF sa linkom za proveru), bez štampanja?

**Rad sa V-PFR-om**
9. Ako ESIR ne dobije odgovor od V-PFR-a (timeout), da li je provera `GET /api/v3/invoices/{RequestId}` ispravan način da se utvrdi da li je račun izdat, i posle koliko vremena je odgovor pouzdan? Na sandbox-u smo videli da ponovljen RequestId pravi novi račun, a da nepoznat RequestId vraća `null`.
10. Šta se izmenom Zakona o fiskalizaciji („Sl. glasnik RS“ br. 80/26) menja za ESIR, i do kog roka mora da se uskladi?

**Dokumentacija**
11. Koja je važeća verzija Tehničkog uputstva za administrativni i tehnički pregled ESIR-a? Da li postoji zvanična istorija izmena?
12. Da li je za Napredni obavezan i izveštaj o evidentiranom prometu (presek stanja)? Da li je obavezno podeljeno plaćanje (više načina plaćanja na jednom računu)?

Unapred zahvaljujemo.

S poštovanjem,
[ime i prezime]
[naziv firme], PIB [PIB]
[telefon]

---

Napomena za nas: ostala pitanja (PU-xx u `pitanja.md` i Q-xx u `requirements-raw.md`) idu u drugi mejl, kad dobijemo odgovor na ovaj. Kraći mejl dobija brži odgovor.
