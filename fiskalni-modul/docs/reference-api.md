# Poređenje javnih API-ja odobrenih ESIR provajdera (referenca za dizajn)

Datum prikupljanja: 2026-12-25. Sadržaj je sopstveni sažetak strukture javno dostupnih stranica; nijedan tekst, kod ni brend nije preuzet. Gde dokumentacija ćuti, piše "nije nađeno". Ništa nije izvedeno iz pretpostavki.

Napomena o upotrebi: ovaj dokument služi samo kao pregled strukture (koji endpointi, koji koncepti postoje). Pravni status korišćenja tuđe dokumentacije je u poslednjoj tabeli.

## Pokrivenost provajdera

| Provajder | Status izvora |
| --- | --- |
| FiskalAPI (fiskalapi.rs) | pročitano u celini (docs, cene, uslovi, REST stranica, llms.txt) |
| eFiskalizacija.cloud | pročitano (API referenca, autentifikacija, brzi start, webhooks, cene, uslovi) |
| Otkucaj (otkucaj.com) | pročitano (api.md, uslovi, početna) |
| Teron (api.teron.rs) | pročitana javna dokumentacija; doc.teron.rs i pos.teron.rs nisu dostupni iz okruženja |
| Tezga / GoSimple (tezgafiskal.com, gosimple.space) | pročitano (API stranica, OpenAPI JSON, uslovi); gosimple.space je samo matična platforma bez API dokumentacije |
| Badi (badi.rs) | pročitano (API dokumentacija, cenovnik, uslovi) |
| Badi LPFR (lpfr.badi.rs) | preusmerava na stranicu proizvoda StoreBuddy L-PFR; API dokumentacija nije nađena |
| Octopos (octopos.rs) | nije dostupno iz okruženja (HTTP 403, zaštitna provera pre sadržaja) |
| FiscComm (fiscomm.rs) | nije dostupno iz okruženja |

## Tabela A: endpointi, autentikacija, idempotentnost, greške

| Provajder | Endpointi / tipovi računa / refundacija | Auth | Idempotentnost | Kodovi grešaka |
| --- | --- | --- | --- | --- |
| FiskalAPI | REST, JSON, bazni host api. poddomen. Jedan POST po tipu: promet, avans, zatvaranje avansa (avansna refundacija), kopija, predračun (+ refundacija predračuna), obuka (+ refundacija obuke), refundacija. Konačni račun posle avansa je običan promet sa referencom na avansnu refundaciju. Delimične refundacije: da, uz poseban transactionId. Dodatno: lista artikala (GET/PUT), potrošnja, status | Bearer ključ; odvojeni test i live ključ istog oblika poziva | Da: klijentski transactionId; ponovljen poziv vraća isti račun sa oznakom ponavljanja; bez njega zaštite nema. Ključ = klijent + tip + smer + ID | 400 telo, 401 ključ, 402 mesečni limit, 403 nalog neaktivan, 409 prethodni pokušaj nerazrešen, 502 greška V-PFR-a (uz polje statusRacuna "nepoznato": ne ponavljati automatski) |
| eFiskalizacija.cloud | Jedan "multitenant" endpoint za fiskalizaciju; tip računa kao polje (prodaja, avans, proforma, kopija, obuka), vrsta transakcije sale/refund; poseban endpoint za delimično korišćenje avansa (avansna refundacija + završni račun u jednom pozivu); status, lista računa, PDF, slanje mejlom, test (samo sandbox); dodatno e-faktura (SEF) | HMAC-SHA256 potpis (API ključ + tajna, timestamp, verzija potpisa 2); tolerancija sata 5 min | Da: klijentski broj računa; ponovljen zahtev vraća postojeći račun uz oznaku duplikata; zaštita i od ponovljenog potpisa | 207 delimičan uspeh, 400, 401, 403, 404, 409 (broj već upotrebljen / obrada u toku / ponovljen potpis), 422; neuspeh fiskalizacije može stići kao HTTP 200 sa success:false u telu; interni error_code (npr. za kopiju koja već postoji) |
| Otkucaj | REST v1; tipovi Normal, ProForma, Copy, Training, Advance; Sale/Refund. Posebne rute: puna refundacija po ID-u, kopija po ID-u, slanje mejlom, zatvaranje avansa u jednom pozivu; delimična refundacija preko opšteg POST-a. Dodatno: izveštaji, artikli, status | Bearer ključ (neograničen opseg, nema scope-ova); rate limit 240/min | Da: zaglavlje Idempotency-Key ili polje u telu; ključ se rezerviše pre poziva PFR-a; ponovljen poziv vraća isti račun; ključ se oslobađa ako PFR odbije | Jedinstven omotač greške sa kodom: unauthorized 401, rate_limited 429, bad_request 400, validation 422, not_found 404, pfr_error 409 (račun nije izdat), mail_error 409 |
| Teron | Lokalni ESIR API (port 3566) i cloud middleware; svi tipovi kroz jedan POST računa: Normal, Proforma, Copy, Training, Advance; Sale/Refund; avans sa i bez "automatizma" (konačni račun, naredni avans, refundacija avansa). Dodatno: artikli, blagajna, izveštaji, e-fakture, e-otpremnice | Bearer ključ; kod cloud varijante dodatno zaglavlje sa serijskim brojem uređaja | Delimično: neobavezno zaglavlje RequestId (do 32 heksa znaka) služi za naknadnu proveru da li je fiskalizacija prošla (poziv po broju zahteva), ne za automatsko odbacivanje duplikata | Opšte: 200/204 uspeh, 4xx/5xx greška sa detaljima u telu; poseban statusCode 52 samo za e-otpremnice. Nema tabele fiskalnih kodova |
| Tezga / GoSimple | REST, jedan "order" endpoint (račun ili predračun, tok fiskalni/SEF/oba/avans), zasebno: refund (storno ili refundacija, puna ili po stavkama; isti poziv otkazuje avans), advance (otvaranje i zatvaranje avansa), copy; artikli, kupci, kalkulacija, nivelacija, bankovne transakcije | API ključ u zaglavlju; opciono HMAC potpis tela; ključ se može vezati za IP adrese; ključevi samo za čitanje | Da: klijentski externalId; isti ID nikad ne pravi drugi račun, i pri istovremenim zahtevima | 200, 202 (dokument izdat, V-PFR nije prihvatio, uz ok:false; servis sam ponavlja), 400, 401, 402 (pretplata ili paket bez API-ja), 403, 404, 409, 413, 422, 429 uz Retry-After |
| Badi | REST v2 (sandbox i production host); tipovi normal, advance, proforma, training; sale/refund. Posebne rute po broju računa: dodavanje avansne uplate, zatvaranje avansa, kopija, refundacija. Tri režima: javni API (preko aplikacije), lokalni API (bez auth), direktno V-PFR sa sertifikatom u zaglavljima. Dodatno: prodajna mesta, artikli | Basic (ključ:tajna, base64) za javni API; lokalni API bez auth; V-PFR režim šalje sertifikat i PAK u zaglavljima | nije nađeno | Numerisani kodovi u telu 400 (npr. validacija, iznos povraćaja, zbir plaćanja, nedostajuća specifikacija avansa), 404, 500; dokumentacija sama navodi da nije kompletna |
| Badi LPFR | nije nađeno (samo stranica proizvoda) | nije nađeno | nije nađeno | nije nađeno |
| Octopos | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja |
| FiscComm | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja |

## Tabela B: obuka, poreske stope, čitanje nazad, webhook-ovi

| Provajder | Režim obuke / sandbox | Preuzimanje poreskih stopa | Čitanje nazad (po ID-u / broju, PDF/QR) | Webhook-ovi |
| --- | --- | --- | --- | --- |
| FiskalAPI | Obuka je pravi tip računa na pravom bezbednosnom elementu (ne ulazi u promet i ne naplaćuje se). Zasebno test ključ: sandbox, ništa ne ide Poreskoj | Da: status endpoint vraća obveznika i aktuelne oznake/stope; dokumentacija izričito zabranjuje ručno kucanje stopa | Da: po klijentskom ID-u ili PFR broju (vraća broj, iznos, vreme, verifikacioni link; QR i žurnal dok je zapis sačuvan 35 dana); pretraga po datumu, kupcu, vrsti. QR kao slika u odgovoru. PDF: nije nađeno. U sandboxu se računi ne pamte | nije nađeno (API ne šalje webhook-ove; spominje se samo zaštita od ponovljenih webhook-ova na strani prodavca) |
| eFiskalizacija.cloud | Tip "obuka"; poseban test endpoint samo u sandboxu; besplatan testni nalog sa mesečnim limitom računa; sandbox koristi druge stope od produkcije | nije nađeno (stopa se šalje po stavci; sandbox 19/10/0, produkcija 20/10/0; nema endpointa za preuzimanje) | Da: lista računa (filter po klijentskom broju i poslovnom prostoru, paginacija), PDF po PFR broju (inline ili download), QR u odgovoru; slanje računa mejlom | Da: događaji uspešne i neuspele fiskalizacije (plus SEF događaji); HTTPS URL; opcioni potpis isporuke; do 3 pokušaja sa rastućim razmakom; 4xx (osim 429) prekida ponavljanje |
| Otkucaj | Tip Training; dva okruženja po instalaciji (sandbox Poreske uprave i production) sa potpuno odvojenim podacima; ugrađeni demo PFR simulator dok se ne poveže pravi | Da: poseban endpoint za oznake i stope; dokumentacija savetuje da se nikad ne računa porez lokalno | Po UUID-u računa; lista sa paginacijom; žurnal kao običan tekst; dokument kao HTML ili PDF (A4/A5 varijante); QR slika u odgovoru. Po PFR broju: nije nađeno | nije nađeno |
| Teron | Tip Training; primeri su generisani na test okruženju Poreske uprave sa drugačijim stopama; poseban sandbox nalog: nije nađeno | Da: status poziv vraća važeće i buduće stope po kategorijama | Da: po broju računa (sa slikom računa u više izgleda), poslednji račun, po broju zahteva, pretraga (CSV izlaz); QR u odgovoru | nije nađeno |
| Tezga / GoSimple | Obuka: nije nađeno. Sandbox Poreske uprave sa test sertifikatom, plus demo nalog u simulaciji (PFR broj sa prefiksom MOCK, ništa ne ide Poreskoj); okruženje se čita iz poziva za oznake, jer test i produkcioni ključ izgledaju isto | Da: poseban endpoint vraća oznake, stope i okruženje naloga | Da: po internom ID-u ili po klijentskom broju porudžbine; odgovor nosi PFR broj, brojač, verifikacioni URL, sadržaj QR-a, javni link i PDF bez prijave | Da: račun fiskalizovan, greška računa, refundacija izvršena, storno izvršen; potpis HMAC-om; ponavljanje posle 1, 5, 15, 60, 360 minuta |
| Badi | Tip training; zasebno sandbox okruženje (API i aplikacija) | nije nađeno (nema endpointa; oznake se pojavljuju u specifikaciji avansa i u odgovoru kao poreske stavke) | Dokumentovane rute za čitanje samo za prodajna mesta i artikle; račun se u rutama adresira po ID-u ili broju, ali GET računa nije nađen. PDF/QR: kroz odgovor izdavanja (journal, verifikacioni URL, QR) i opcije isporuke (štampač, A4, mejl, PDF) | nije nađeno |
| Badi LPFR | nije nađeno | nije nađeno | nije nađeno | nije nađeno |
| Octopos | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja |
| FiscComm | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja |

## Tabela C: cena, uključivanje, uslovi korišćenja

| Provajder | Model cene | Uključivanje / sandbox | Uslovi korišćenja (može li se dokumentacija koristiti kao referenca?) |
| --- | --- | --- | --- |
| FiskalAPI | Stepenasto po izdatom računu u mesecu (9, 4, 3, 1,5 din po nivoima), bez pretplate, mesec bez računa je 0; opcioni dodaci (KPO knjiga, L-PFR proizvod); enterprise po dogovoru. Probni računi, kopije i predračuni se ne naplaćuju | Zahtev za test ključ preko sajta; live ključ kad korisnik poveže svoj bezbednosni element; bez naknade za uključenje | Uslovi ne govore o dokumentaciji. robots.txt izričito dozvoljava indeksiranje i AI alate, ali to nije licenca. Eksplicitna dozvola za preuzimanje: nije nađeno. Dokumentacija je javna bez naloga |
| eFiskalizacija.cloud | Dva paketa u evrima: Starter po uspešnom dokumentu, bez pretplate; Standard mesečno po poslovnom prostoru uz nižu cenu po dokumentu, uz opcionu jednokratnu naknadu za vođeno puštanje u produkciju. Fakturisanje u dinarima po kursu | Kredencijali i PEM sertifikat se šalju mejlom; besplatan testni nalog sa mesečnim limitom; namenjeno prodaji na daljinu, ne maloprodaji sa fizičkim POS-om | Dokumentacija je imovina provajdera; uslovi je ne licenciraju za dalju upotrebu. Pravo korišćenja kao reference: nije izričito dato |
| Otkucaj | Besplatno do 25.1.2027, zatim tri plana u dinarima po mesecu (kasa u pregledaču, veb prodavnica/API, L-PFR + kasa); cena konačna, bez PDV-a | Nalog otvara provajder po sopstvenoj proceni; sandbox i production po instalaciji; API ključeve pravi administrator u aplikaciji | Dokumentacija zaštićena autorskim pravom; zabranjena preprodaja, white label i umnožavanje softvera i dokumentacije bez pisane dozvole. Korišćenje kao reference: nije izričito dozvoljeno |
| Teron | nije nađeno (spominju se samo licence koje otključavaju funkcije, npr. Plus, lager, e-fakture) | API ključ (i serijski broj za cloud); lokalna instalacija ili cloud middleware; zaseban sandbox nalog: nije nađeno | nije nađeno |
| Tezga / GoSimple | Fiksna pretplata, API pozivi se ne naplaćuju; direktan API samo u višim paketima (niži paket dobija 402); plaćanje unapred za 3, 6 ili 12 meseci | Test na sandboxu Poreske uprave ili u simulaciji; ključ pravi korisnik u podešavanjima; bezbednosni element korisnik sam predaje | Dokumentacija i softver su svojina provajdera; zabranjeno kopiranje, preprodaja i izdavanje trećim licima. Korišćenje kao reference: nije izričito dozvoljeno |
| Badi | Mesečni paketi po prodajnom mestu u dinarima bez PDV-a (osnovni sa malim brojem računa i doplatom po računu, dva viši sa neograničenim brojem računa), dodatne usluge po satu; probni period 14 dana | Ključ i tajna se prave u aplikaciji; sandbox i production hostovi; lokalni API server od određene verzije aplikacije | Dokumentacija ostaje imovina provajdera. Korišćenje kao reference: nije izričito dozvoljeno |
| Badi LPFR | nije nađeno | nije nađeno | nije nađeno |
| Octopos | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja |
| FiscComm | nije dostupno iz okruženja | nije dostupno iz okruženja | nije dostupno iz okruženja |

Zaključak o uslovima: nijedan provajder nije izričito dozvolio preuzimanje dokumentacije. Zato koristiti samo strukturu i koncepte (imena operacija, tokovi), a ne tekst, primere, nazive polja kao celinu ni brendiranje. Pitanje pravnog tumačenja prepustiti osobi koja odlučuje.

## Izvori

Sve stranice preuzete 2026-12-25 (curl).

- https://fiskalapi.rs/docs/ (2026-12-25)
- https://fiskalapi.rs/cene/ (2026-12-25)
- https://fiskalapi.rs/uslovi/ (2026-12-25)
- https://fiskalapi.rs/rest-api-fiskalizacija/ (2026-12-25)
- https://fiskalapi.rs/llms.txt (2026-12-25)
- https://fiskalapi.rs/robots.txt (2026-12-25)
- https://efiskalizacija.cloud/user-docs/api-referenca.php (2026-12-25)
- https://efiskalizacija.cloud/user-docs/autentifikacija.php (2026-12-25)
- https://efiskalizacija.cloud/user-docs/brzi-start.php (2026-12-25)
- https://efiskalizacija.cloud/user-docs/webhooks.php (2026-12-25)
- https://efiskalizacija.cloud/cene (2026-12-25)
- https://efiskalizacija.cloud/terms (2026-12-25)
- https://otkucaj.com/ (2026-12-25)
- https://otkucaj.com/api.md (2026-12-25)
- https://otkucaj.com/uslovi (2026-12-25)
- https://api.teron.rs/ (2026-12-25)
- https://gosimple.space/ (2026-12-25)
- https://gosimple.space/pravno/uslovi-koriscenja (2026-12-25)
- https://tezgafiskal.com/api-za-fiskalizaciju (2026-12-25)
- https://tezgafiskal.com/api/openapi.json (2026-12-25)
- https://tezgafiskal.com/uslovi-koriscenja (2026-12-25)
- https://badi.rs/ (2026-12-25)
- https://badi.rs/api-docs/ (2026-12-25)
- https://badi.rs/cenovnik/ (2026-12-25)
- https://badi.rs/uslovi-koriscenja/ (2026-12-25)
- https://lpfr.badi.rs (preusmereno na https://dvsoftware.rs/proizvodi/storebuddy-lpfr/) (2026-12-25)

Pokušano, nije dostupno iz okruženja: https://fiscomm.rs/ (blokirano mrežom), https://octopos.rs/ (HTTP 403), https://doc.teron.rs i https://pos.teron.rs/api (blokirano mrežom).

## Šta preuzeti / šta izbeći (samo na nivou strukture)

Preuzeti:
- Jedan klijentski ključ idempotentnosti (broj porudžbine) na svakom pozivu izdavanja, sa jasnim ponašanjem za ponovljen zahtev i za neizvestan ishod (poseban status "nepoznato" umesto automatskog ponavljanja).
- Čitanje nazad po klijentskom ID-u i po fiskalnom broju, jer se odgovor izdavanja može izgubiti.
- Odvojeni sandbox i produkcija, uz poziv koji vraća aktivno okruženje, da test ne izda pravi račun.
- Poreske stope i oznake uvek iz izvora (endpoint), nikad ručno upisane.
- Jedinstven omotač greške sa stabilnim kodom, razlika "račun nije izdat" naspram "ishod nepoznat".
- Svi tipovi (promet, avans, kopija, predračun, obuka) i refundacija (puna i delimična) kao eksplicitne operacije; zatvaranje avansa kao jedan atomski tok.
- Opcioni potpisani webhook-ovi sa ograničenim ponavljanjem i događajima za uspeh i neuspeh.
- Ograničenje broja zahteva sa standardnim zaglavljima i bezbednosna vezivanja ključa (IP, odvojeni ključevi po integraciji).

Izbeći:
- Greške fiskalizacije koje stižu kao HTTP 200 sa success:false (teško za klijente).
- Pomešana imena (srpska i engleska polja, ćirilica u vrednostima) bez jasne politike.
- Ključ bez opsega prava (svi ključevi mogu sve).
- Test i produkcioni ključ istog oblika bez jasne oznake okruženja u samom ključu.
- Zavisnost ponašanja stopa od okruženja (različite stope u sandboxu i produkciji) bez eksplicitne podrške u API-ju.
- Nepotpuna dokumentacija bez verzionisanja i bez istorije izmena.
- Kopiranje tuđih tekstova, primera i brendiranja; ostati na sopstvenim imenima i opisima.
