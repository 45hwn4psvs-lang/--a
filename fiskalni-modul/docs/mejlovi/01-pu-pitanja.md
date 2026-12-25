# Mejl 01: pitanja Poreskoj upravi (samo ono što dokumentacija ne rešava)

- **Status:** nacrt u Gmail-u, nije poslat. Šalje se tek uz potvrdu vlasnika.
- **Pravilo vlasnika:** ne pitamo ništa što piše u propisima ili pomoći. Odgovori iz dokumentacije su u `odgovori-iz-propisa.md`.
- **Za:** budiefiskalizovan@purs.gov.rs
- **Naslov:** Pitanja dobavljača ESIR-a pre podnošenja zahteva za odobrenje (cloud ESIR)

---

Poštovani,

registrovani smo kao dobavljač na Razvojnom okruženju i razvijamo ESIR razreda Napredni, sa prenosivim odobrenjem, kao cloud servis za internet prodavnice. Račune izdaje preko V-PFR-a sa fajl sertifikatom. Propise i uputstva smo proučili. Odgovor na sledeća pitanja u njima nismo našli:

1. Da li cloud ESIR sme da čuva i koristi .pfx sertifikat obveznika za V-PFR u njegovo ime, i pod kojim uslovima (ugovor ili ovlašćenje, način čuvanja)?
2. Da li podaci ESIR-a (izdati računi, žurnal) smeju da se čuvaju na serveru u EU, van Republike Srbije?
3. Po čl. 9 Uredbe o registru elemenata EFU, promena na odobrenom elementu traži nov zahtev. Da li je promena na delu sistema koji nije ESIR „promena na elementu“? Mislimo na promenu infrastrukture ili novu klijentsku aplikaciju koja koristi isti, nepromenjen API ESIR-a.
4. Da li više prodajnih mesta istog poslovnog prostora (na primer više web prodavnica) sme istovremeno da koristi jedan isti .pfx sertifikat preko V-PFR-a?
5. Ako ESIR ne dobije odgovor od V-PFR-a, posle koliko vremena je odgovor `null` na `GET /api/v3/invoices/{RequestId}` pouzdan dokaz da račun nije izdat?
6. Koje je dozvoljeno odstupanje sata između ESIR-a i PFR-a?
7. Koja je važeća verzija Tehničkog uputstva za administrativni i tehnički pregled ESIR-a, i da li se plaća taksa za podnošenje zahteva?

Unapred zahvaljujemo.

S poštovanjem,
