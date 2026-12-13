# Nalog za Canvas: modul „Fiskalni računi“ unutar e-most › Računi

Datum: 12. 12. 2026. Naručilac: vlasnik. Izvor: sesija „ECR fiskalni modul razvoj“, prompt
`fiskalni-modul/PROMPT-razvoj.md` (repo `45hwn4psvs-lang/--a`, grana `claude/bold-mendel-hc3f4r`).

**Cilj:** table u Canvasu za sve ekrane fiskalnog modula. Po tim tablama se kreće u razvoj.
Prvo slike, pa odobrenje vlasnika, pa kod, kao i do sada.

**Pravila:**
- Postojeći izgled e-mosta: siva celina sa belim poljem, slojevitost kao na tablama Nabavke.
- Računar 1280 je glavni, telefon 390 samo za POS blokove i kartice stanja.
- Nazivi po `docs/plan/PROMPT-TEKSTOVI-2026-12-12.md` i `docs/plan/PROCESI-2026-12-12.md`:
  imenička fraza za listu, korak i status; glagol samo na dugmetu.
- Svaka tabla nosi napomenu „Nije odobreno: čeka pregled vlasnika“.

---

> **Oblik ekrana (e-most, 13. 12. 2026.):** svaka strana je Page (naslov i radnje u naslovnoj traci)
> + celine: sivo zaglavlje sa nazivom, belo polje, napomena ispod; najviše dva bela sloja. Status je
> filter i kolona, nikad tabovi. Delovi iz `app/components/ui.tsx`. Prvi crtež 11 ekrana:
> e-most, lokalna grana `fiskalni-izgled`, komit 727fe3a (`tools/screens/fiskalni.screens.tsx`).

## 0. Šta modul radi (za kontekst crtača)

- Izdaje fiskalne račune Poreskoj upravi (PU). Klijent bira **ko izdaje**: **Minimax** (kao danas,
  samo A4) ili **e-most** (naš ESIR, klasa *Napredni*, A4 i termalno).
- Naš ESIR potpisuje račune kod PU na dva načina:
  - **V-PFR** (preko interneta, sertifikat u fajlu): gradi se **prvi**;
  - **L-PFR** (uređaj u radnji): dolazi kasnije; u podešavanju se vidi, ali je **zaključan, „uskoro“**.
- Knjige i magacin i dalje vodi Minimax (ili Shopify za magacin); fiskalni modul radi **samo fiskalizaciju**.
- Izvori računa:
  - porudžbine sa sajta: avans na uplatu, konačni na slanje, storno, transport povrata;
  - Shopify POS u salonu: prodaja, povraćaj, zamena;
  - ručno iz e-mosta (A4).

---

## 1. Podešavanje: Računi › Fiskalizacija

Obrazac sa četiri oka, verzijama podešavanja i dnevnikom, kao ostala podešavanja e-mosta.
Na vrhu je kartica stanja (vidi 7).

### 1.1 Fiskalna mesta i pravila (vlasnik, 13. 12. 2026.: zamenjuje prekidač Minimax / e-most)

Klijent može imati više firmi, više prodavnica (Shopify i drugi kanali), više lokacija i više
Minimax blagajni. Zato nema jednog prekidača „ko izdaje“, nego dve tabele:

**A. Fiskalna mesta**: svako mesto koje izdaje račune. Koliko god ih treba.
- Kolone: naziv (npr. „Salon Beograd · kasa 1“), sistem (e-most / Minimax), firma ili Minimax
  nalog i organizacija, poslovni prostor i uređaj (ili Minimax blagajna), potpis (V-PFR; L-PFR
  zaključan „uskoro“), okruženje (Proba / Produkcija, samo za e-most), sertifikat (važi do),
  stanje veze.
- „+ Dodaj fiskalno mesto“: bira se sistem, pa podaci za taj sistem (za e-most: sertifikat,
  lozinka, PAK, vidi 1.2; za Minimax: nalog, organizacija, blagajna).
- e-most mesto u produkciji je **zaključano** dok se ne upiše rešenje PU (broj, IB ESIR-a, verzija).

**B. Pravila: koje fiskalno mesto izdaje račun.**
- Kolone: redni broj, prodavnica, kanal (sajt, Shopify POS, B2B, ručno…), lokacija, vrsta računa,
  → fiskalno mesto, štampa, važi od.
- Proverava se odozgo nadole, važi prvo pravilo koje odgovara; prazno polje = „bilo koje“.
- Poslednji red je uvek „Sve ostalo → ne izdaje se, ide u Za pregled“.
- Avans i konačni račun iste porudžbine uvek izdaje isto fiskalno mesto; posle promene pravila
  otvoreni avansi se zatvaraju tamo gde su izdati (ili se uvoze, vidi 4.3).
- „Važi od“ omogućava prelaz bez prekida (do tog dana važi staro pravilo).
- Kartica na vrhu: broj fiskalnih mesta po sistemu, koliko veza radi, da li su sve prodaje pokrivene.

**C. Knjige i magacin** (posebno, ne utiče na fiskalizaciju): knjigovodstvo (Minimax · firma /
izvoz za knjigovođu), magacin (Minimax / Shopify).

### 1.2 Fiskalno mesto (e-most): potpis, sertifikat, štampa
Red se otvara u bočnom panelu:
- **Bezbednosni element za V-PFR:**
  - polja: fajl sertifikata (.p12 / .pfx), lozinka, PAK;
  - posle čuvanja se prikazuju samo JID, ime na sertifikatu, „važi do“ i dugme „Zameni sertifikat“;
  - lozinka i PAK se nikad ne prikazuju ponovo.
- **L-PFR (zaključano):**
  - siva kartica „Fiskalna kutija: uskoro“;
  - kratak opis: uređaj u radnji, uključi se u ruter, radi i bez interneta.
- **Štampa:**
  - izbor: A4 · termalno 80 mm · termalno 58 mm;
  - štampač: „Shopify POS štampač (Epson/Star)“ ili „A4 iz pregledača“.
- **Dugme „Proveri vezu“:**
  - poziva PU i prikazuje: dostupno / nije dostupno, poreske stope iz PFR-a i datum isteka
    sertifikata;
  - čuvanje nije moguće dok provera ne prođe.

### 1.3 Načini plaćanja
- Režim (jedan od dva, međusobno isključivi; kao u Minimax fiskalnoj blagajni):
  - **Standardni:** gotovina, platna kartica, ček, instant plaćanje, prenos na račun, vaučer,
    drugo bezgotovinsko;
  - **Ugostiteljstvo/pekare:** kartica, ček i instant idu kao gotovina.
- Tabela mapiranja: **naziv načina plaćanja u Shopify-ju** → **vrsta plaćanja na računu**
  (npr. „Kartica (banka)“ → Platna kartica).
- Nepoznat naziv ide u „Za pregled“. Prikazati primer reda sa upozorenjem.

### 1.4 Poreske oznake
- Pregled važećih stopa koje vraća PFR. Kolone: oznaka (Ђ, Е, Г, А…), stopa, naziv, važi od.
  Samo za čitanje.
- Mapiranje **PIM oznaka PDV** (S20, S10, Z, E, OE) → **poreska oznaka PU**.
- Napomena: „Stavka bez stope u PIM-u ne ulazi na račun; ide u Za pregled.“

### 1.5 Izgled računa
- Logo na vrhu termalnog računa (da/ne);
- dodatni tekst ispod fiskalnog dela (do `[N]` znakova);
- jezik računa: srpski latinica · ćirilica;
- e-pošta kupcu sa računom (da/ne; šalje racun-posta).
- Pregled uživo desno: termalni 80 mm i A4, sa probnim podacima (vidi 6).

### 1.6 Operateri (kasiri)
Radnik (Shopify ili e-most) → **ime i prezime** kasira na računu; mnogo kasira, pretraga po imenu. Podrazumevano za internet: „WEB KASA“.

---

## 2. Lista: Računi › Fiskalni računi (elektronski žurnal)

- **Jedna lista za sve:** računi svih fiskalnih mesta (Minimax i e-most), svih prodavnica i lokacija.
- **Sačuvani prikazi** (npr. „Salon Beograd“): meni „Prikaz“ u naslovnoj traci i radnja „Sačuvaj prikaz“.
  Ne kao tabovi: status je u e-mostu uvek filter uz pretragu i kolona tabele, nikad red tabova.
- **Filteri** (čipovi, svaki sa višestrukim izborom i pretragom; „+ Filter“ dodaje ostale; „Očisti“):
  period · prodavnica · **fiskalno mesto** (stablo: sistem → firma/organizacija → mesto, sa „Izaberi
  sve“, „Ništa“ i „samo ovo“) · kanal · lokacija · kasir · vrsta · transakcija · plaćanje · stanje ·
  potpis (V-PFR/L-PFR) · iznos od–do.
- **Pretraga:** PFR broj, porudžbina, kupac, iznos.
- Iznad tabele zbir za izabrano: broj računa, promet, refundacije.
- **Kolone:** PFR broj, vreme PFR, vrsta · transakcija, iznos, **kasir (ime i prezime, sa inicijalima)**,
  porudžbina, plaćanje, fiskalno mesto, prodavnica · kanal, lokacija, stanje; brojač je u detaljima.
- **PFR broj i broj porudžbine se kopiraju** jednim klikom (ikonica; posle klika „Kopirano“).
- **Širina:** tabela se pomera levo-desno; PFR broj (levo) i Status (desno) ostaju na mestu.
  „Kolone“ bira koje se vide i redosled; „Gusto“ menja visinu reda. Izbor se pamti po korisniku.
- **Vrsta:** Promet · Avans · Kopija · Predračun · Obuka. **Transakcija:** Prodaja · Refundacija.
- **Status:** Izdat · U obradi · Odbijen · Ishod nepoznat (provera u toku) · Za pregled.
  Ishod nepoznat se nikad ne ponavlja sam, ima posebnu oznaku.
- **Prazno stanje:** „Još nema fiskalnih računa.“ U probi: „Računi obuke se ovde vide sa oznakom PROBA.“

## 3. Detalji računa (bočni panel ili strana)

- **Levo:** žurnal kako izgleda na papiru (termalni izgled), QR kod, veza „Proverite račun kod
  Poreske uprave“.
- **Desno:**
  - podaci: porudžbina, kupac (ID kupca ako postoji), plaćanja, porezi po oznaci;
  - **povezani računi** (lanac: avans, uplate, refundacije, konačni, kopije);
  - Tok (dnevnik radnji).
- **Akcije:**
  - Štampaj (termalno / A4);
  - Preuzmi PDF;
  - Pošalji e-poštom;
  - Izdaj kopiju;
  - Izdaj refundaciju (cela ili po stavkama; količine ograničene originalom).
- **Refundacija:**
  - traži ID kupca;
  - kod gotovine se automatski pravi i kopija sa linijom za potpis kupca.
- **Storno** greškom izdatog računa je posebna radnja sa obaveznim razlogom.
- **Račun koji je izdao Minimax** [pretpostavka]: podaci dolaze iz dnevnika porudžbine (`fiskal.racuni`),
  levo je A4 PDF iz Minimax-a. Akcije: Preuzmi PDF, Pošalji e-poštom. Refundacija i storno idu
  preko Minimax-a (kao danas), sa napomenom „Izdao Minimax: refundacija se izdaje u Minimax-u“.
  Termalna štampa i kopija iz e-mosta nisu ponuđene.

## 4. Avansi

### 4.1 Lista avansnih lanaca
- **Kolone:** PFR broj prvog avansa, porudžbina, datum, stanje, uplaćeno, zatvoreno, preostalo,
  lokacija, izdavalac.
- **Stanje:** Otvoren · Delimično zatvoren · Zatvoren.

### 4.2 Detalj lanca
- Vremenska linija lanca: prva uplata, dodatne uplate, refundacije, konačni račun.
- Akcije:
  - Dodaj uplatu;
  - Zatvori konačnim računom (izdaje refundaciju avansa i konačni zajedno; ako refundacija ne
    prođe, konačni se ne izdaje i to piše na ekranu);
  - Refundacija.

### 4.3 Uvoz avansa iz prethodnog sistema (npr. Minimax)
- **Polja:** PFR broj poslednjeg avansa, datum i vreme, lokacija, kasir, ID kupca, plaćanja po
  načinu, specifikacija po poreskoj oznaci.
- **Pravilo na ekranu:** zbir plaćanja = zbir specifikacije, inače se ne čuva (prikazati grešku uživo).
- Oznaka „Uvezen“ u listi. Brisanje je moguće samo dok lanac nema drugih računa.

## 5. Presek stanja (izveštaj za period)

- Izbor perioda i lokacije.
- **Zbirovi:** broj računa po vrsti i transakciji; iznosi po načinu plaćanja; iznosi i porez po
  poreskoj oznaci; artikli (količina, iznos).
- Dugmad: Štampaj (termalno / A4), Preuzmi (PDF, CSV).

## 6. Izgled računa (posebne table)

Žurnal dolazi od PU i štampa se **bez izmena**. Crtač pravi primere sa probnim podacima.

**Primeri:**
- **Termalni 80 mm i 58 mm:**
  - logo (opciono);
  - „============ FISKALNI RAČUN ============“;
  - PIB, naziv, mesto, adresa, kasir, ESIR broj (oblik `IB/verzija`);
  - „Promet prodaja“, stavke (naziv, cena, količina, ukupno, oznaka);
  - ukupan iznos, plaćanja, porez po oznaci, PFR vreme, PFR broj računa, brojač;
  - **QR kod 40–50 mm između poslednje „====“ linije i „KRAJ FISKALNOG RAČUNA“**;
  - ispod: dodatni tekst.
- **Isti račun na A4** (za firme i avanse).
- **Varijante:**
  - Avans;
  - Konačni (refundacija avansa i promet);
  - Refundacija;
  - **Kopija**, **Predračun**, **Obuka**: natpis „OVO NIJE FISKALNI RAČUN“ duplo većim slovima;
  - kopija refundacije sa linijom „Potpis kupca“.

## 7. Kartica stanja (Početna e-mosta i vrh podešavanja)

- „Fiskalizacija“: izdavalac, okruženje (PROBA / PRODUKCIJA), V-PFR dostupan / nije dostupan.
- Upozorenja:
  - „Sertifikat ističe za N dana“;
  - „N računa čeka izdavanje“;
  - „N u Za pregled“.
- Telefon 390: ista kartica, sažeta.

## 8. Za pregled (fiskalni razlozi)

Razlozi, svaki sa jasnom rečenicom i jednim dugmetom:
- stavka bez PDV stope u PIM-u;
- nepoznat način plaćanja;
- ishod nepoznat (dugme „Proveri kod PU“);
- neslaganje iznosa do pare;
- avans se ne poklapa sa konačnim;
- sertifikat istekao.

## 9. Shopify POS (iPad, i telefon 390)

- **Blok posle naplate „Fiskalni račun“**, tri stanja:
  - „Izdaje se…“;
  - „Izdat, PFR broj …, štampa se“, sa dugmetom „Štampaj ponovo“;
  - greška (crveno, „Pokušaj ponovo“; „Račun je zapisan u e-mostu, Za pregled“).
- **Blok u detaljima porudžbine:** lista fiskalnih računa porudžbine; Štampaj ponovo, Kopija,
  Izdaj refundaciju.
- **Napomena za podešavanje POS-a (tekst u e-mostu):**
  - isključiti Shopify-jev nefiskalni račun;
  - isključiti plaćanje van mreže.

## 10. Kasnije (samo jedna siva tabla „uskoro“)

- „Fiskalne kutije“: lista uređaja (serijski broj, lokacija, stanje L-PFR-a, vreme, poslednje javljanje).
- Dugme „Dodaj fiskalnu kutiju“ je zaključano.

---

## Uloge (ko šta vidi)

| Uloga | Prava |
|---|---|
| Super admin | podešavanja: predlaže i odobrava (četiri oka) |
| Admin finansija | sve liste i izveštaji; podešavanja samo predlaže |
| Kasir (POS) | samo POS blokovi; ponovna štampa i kopija; refundacija prema dozvoli |

## Šta vratiti

Na kraju vratiti sesiji „ECR fiskalni modul razvoj“ (session_01CLYtWebq8hdPJjYidmuC9u):
1. link na Canvas i spisak tabli;
2. odluke koje je crtač sam doneo (označene [potvrditi]);
3. otvorena pitanja za vlasnika.

U kod se ne ide pre odobrenja vlasnika.
