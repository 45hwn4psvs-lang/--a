# Matrica zahteva (početna verzija)

Lanac: zahtev (R-xxx iz `requirements-raw.md`) → funkcija → test → dokaz.
Statusi:
- **P** = pokriva postojeći prototip `jezgro/`, koji je nastao pre povelje i nije potvrđen kao kod faze 2;
- **D** = treba izgraditi;
- **?** = zavisi od odgovora PU ili od odluke (ADR);
- **N/P** = ne primenjuje se, uz razlog.

Testovi su planirani (T-xxx) i još ne postoje. Dokaz je ono što ide u dosije za PU ili u interni izveštaj.

## Matrica

| # | Zahtevi | Funkcija | Test | Dokaz | Status |
|---|---|---|---|---|---|
| M-01 | R-006, R-008, R-009, R-018, R-025 | Politika verzija: ESIR broj = IB + „/“ + verzija; zamrznut build sa hešom; novo odobrenje kad se menja izgled računa | T-001 ESIR broj na svakom računu | Hash builda, beleška o izdanju | D, ADR (j) |
| M-02 | R-027, R-028–R-032 | Razred Napredni, prenosivo: svih 10 kombinacija vrste i transakcije, sa i bez ID kupca | T-010…T-019, po jedan za svaku kombinaciju | Uzorci računa (slike sa PFR brojem) | P za tok, D za uzorke |
| M-03 | R-118, R-119, R-120, R-128 | **Rad sa L-PFR-om obavezan za ESIR koji nije internet prodavnica**; V-PFR sa fajlom; pametna kartica? | T-020 V-PFR | Bar 1 račun potpisan V-PFR-om | Rešeno, ADR (c): prvo odobrenje samo za internet prodavnicu, V-PFR; L-PFR u kasnijoj verziji |
| M-04 | R-104, R-152 | Nema računa bez PFR podataka; nefunkcionalan BE ili prekid veze daje grešku, ne račun | T-030 PFR nedostupan; T-031 loš PFX/PAK | Izveštaj testa | P (klase ishoda), D (API) |
| M-05 | R-105, R-140, R-074 | PFR podaci se ne menjaju i ne izostavljaju; žurnal se štampa doslovno | T-032 poređenje sa PFR odgovorom bajt po bajt | Izveštaj testa | P |
| M-06 | R-106, R-124, R-123 | mTLS sa PFX-om po zahtevu, PAK u zaglavlju; autentifikacija pri pokretanju | T-033 ugovorni test na sandbox V-PFR-u | Log bez tajni | P (port), D (sandbox) |
| M-07 | R-125, R-142 | URL-ovi nisu zakucani: V-PFR URL iz sertifikata (OID) ili iz konfiguracije | T-034 drugi URL po okruženju | — | D |
| M-08 | R-087–R-092 | Poreske stope samo iz PFR-a (status/environment-parameters); bez zakucanih oznaka; nepoznata oznaka blokira račun | T-040 sandbox oznake se razlikuju od produkcijskih; T-041 nepostojeća stopa | Izveštaj testa | P (keš stopa), D (environment-parameters) |
| M-09 | R-077–R-080, R-138, R-139 | Modul za novac: 4 decimale ka PFR-u, 2 na papiru, half-up; brojevi kao JSON brojevi | T-050 vektori za PDV, popuste i zaokruživanje | Tabela vektora | P (para, BigInt), ? (4 decimale) |
| M-10 | R-093–R-097 | Načini plaćanja 0–6; podeljeno plaćanje; kusur = stvarni iznos u kasi | T-051 kusur; T-052 mešovito plaćanje | Uzorci | P (delom), ? (R-097 „svi obavezni“) |
| M-11 | R-042–R-047, R-154 | ID kupca i opciono polje po šifarniku; opciono polje samo na PP | T-060 validacija šifarnika | Uzorci | D |
| M-12 | R-048 | Kasir na računu | T-061 | Uzorak | P |
| M-13 | R-049–R-055, R-110 | Referentni broj i vreme po matrici obaveznosti; obavezan unos reference za refundaciju i kopiju | T-062 matrica obaveznosti | Uzorci | P (BEZ_REFERENCE), ? (matrica iz boja) |
| M-14 | R-056 | ESIR broj na svim računima; polje u zahtevu nije jasno | T-001 | Uzorak | **?** (Q iz raw) |
| M-15 | R-057, R-058, R-037 | ESIR vreme na AP kod virmanske uplate; uzorak AP sa ESIR vremenom | T-063 | Uzorak | P (dodajUplatu), ? |
| M-16 | R-099–R-103, R-036, R-083 | Avansni lanac: AP → AP → AR → PP, avansni artikli po šiframa 10–13 | T-064 ceo lanac | Uzorak PP koji zatvara AP | P (avansni lanac) |
| M-17 | R-101, R-102, R-067, R-068 | Storno sa PIB-om prodavca kao kupcem; povraćaj sa ID kupca; kopija refundacije sa potpisom; AR se ne daje kupcu | T-065 | Uzorci | P |
| M-18 | R-084–R-086, R-098 | Posebni artikli: vaučer, promet bez naknade „00:“, objekti 30–34, korporativne kartice | T-066 | Uzorci | D |
| M-19 | R-063–R-066, R-069, R-075, R-076 | Izgled računa: naslovna i završna linija, „ОВО НИЈЕ ФИСКАЛНИ РАЧУН“, polje za reklamu na avansu, REFUND | T-070 izgled, snimak (golden) | Slike uzoraka | D, rad e-most sesije za prikaz |
| M-20 | R-070–R-073, R-155, R-071 | QR 40–50 mm; elektronska dostava sa linkom za proveru umesto QR-a | T-071 skeniranje QR-a | Slike | D |
| M-21 | R-072, R-116 | Papir 58 mm ili šire, A4, Shopify POS štampač | T-072 | Fotografije računa | D, ? (57 mm protiv 58 mm) |
| M-22 | R-081, R-082, R-035 | Izbor artikla po imenu i GTIN-u; unos novog artikla; promena cene; 3 decimale količine | T-080 | Ručni test PU | **?** Ko to radi u API ESIR-u: naš panel ili eMost? |
| M-23 | R-112, R-114 | Elektronski žurnal sa pretragom; presek stanja po periodu | T-081 | Ručni test PU | P (pretraga), D (izveštaj) |
| M-24 | R-109, R-115, R-156 | Račun elektronski ili štampan; ESIR: PDF, tekst, link za proveru, osnovno slanje mejlom; eMost: bogati mejlovi, SMS i aplikacija (van elementa) | T-082 | Ručni test PU | D, ADR dopuna o dostavi |
| M-25 | R-117, R-135, R-153 | Ishod nepoznat: provera `GET /invoices/{requestId}` pre ponavljanja; jedinstven RequestId; nikad drugi račun | T-090 timeout; T-091 duplikat i istovremenost; T-092 prekid usred zahteva | Izveštaj testa | P, obavezan Opus pregled |
| M-26 | R-129–R-134, R-137 | V-PFR v3 ugovor: zaglavlja, obavezna polja, kodovi grešaka | T-093 ugovorni testovi na sandbox-u | Izveštaj | P (mapiranje), D (sandbox) |
| M-27 | R-004, R-005, R-141 | Protokol v3 za Srbiju; v4 samo u drugoj zemlji; praćenje zastarevanja API-ja (12 meseci) | — | Beleška u izvorima | N/P sada, praćenje |
| M-28 | R-107, R-127 | Verzija softvera vidljiva u aplikaciji; deklaracija povezivanja i instalacije | T-002 | Upitnik | D |
| M-29 | R-143–R-149 | Dokumentacija: opis, korisničko i instalaciono uputstvo, upitnik za samoprocenu, uzorci | — | Dosije | D (faza 3) |
| M-30 | R-010–R-016, R-024, R-026 | Postupak: tehnički pa administrativni deo; rešenje u roku od 15 dana; učešće dobavljača; čuvanje uzoraka 1 godinu | — | Dnevnik postupka | D (faza 4) |
| M-31 | R-019–R-023 | Održavanje posle odobrenja: ispravke, prijava zloupotreba, povlačenje posle ukidanja | — | Runbook | D (faza 6) |
| M-32 | R-108, R-113, R-150, R-151 | Periferija ne ometa PFR; opcione funkcije; oprema za ručni test | T-083 | Upitnik | ? (cloud bez hardvera, PU-20) |

## Zahtevi iz povelje koje PU dokumentacija ne pokriva (interni)

| # | Zahtev | Funkcija | Test | Status |
|---|---|---|---|---|
| I-01 | Izolacija tenant-a (RLS, organization_id svuda) | Model tenant-a | T-100 curenje između tenant-a kroz stvarnu ulogu baze | D, ADR (e), Opus pregled |
| I-02 | Obuka strogo odvojena od produkcije | Odvojeni ključevi, zastavice i podaci | T-101 | D, ADR (f) |
| I-03 | Idempotency-Key na svakom POST-u | Ključ u PostgreSQL-u | T-091 | P (u memoriji), D (baza) |
| I-04 | Potpisani webhook-ovi sa ponavljanjem | Outbox i dostava | T-102 | P (outbox), D |
| I-05 | Tajne se ne loguju; sertifikati šifrovani po tenant-u (KMS) | Skladište tajni | T-103 skener logova | P (port), D, ADR (g) |
| I-06 | Backup i vraćanje | Runbook i kvartalni test vraćanja | T-104 | D, ADR (h) |

## Praznine i rizici (sažetak)

1. **L-PFR je obavezan za odobrenje** ako ESIR nije samo za internet prodavnicu (M-03). Plan „prvo V-PFR, L-PFR kasnije“ važi za razvoj, ali ne i za predaju zahteva ako u isti proizvod ulazi kasa u radnji (Shopify POS). Za test postoji Razvojni L-PFR na sandbox-u (R-126), pa hardver nije potreban.
2. **Funkcije kase za ručni test PU** (M-22, M-23): izbor po GTIN-u, unos artikla, promena cene, žurnal, presek stanja. ESIR koji je samo API mora negde da ima korisnički interfejs, kod nas ili u eMost-u. Ovo ulazi u ADR (a) i (f).
3. **Pametna kartica za V-PFR** (R-128): u cloud-u je praktično neizvodljiva. Treba proveriti da li je obavezna ili je dovoljan fajl sertifikat.
4. **Neslaganja u izvorima**: matrica referentnog broja, ESIR vreme, R-097 („svi načini plaćanja“), 57 mm protiv 58 mm, polje za ESIR broj. Pitanja su u `requirements-raw.md` (Q-01…Q-30) i u `pitanja.md`.
5. **Prototip `jezgro/`** pokriva dobar deo toka (M-04, M-05, M-16, M-17, M-25). Nastao je pre povelje, kao modul unutar eMost-a, ne kao višetenant servis. U ADR-ovima se koristi kao ulaz, ne kao gotov kod.
