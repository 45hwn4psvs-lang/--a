# Izvori (faza 0)

Redosled važenja: zakon → pravilnici i uredbe → Tehnički vodič i tehničko uputstvo za pregled ESIR-a → stranice PURS i registar → dokumentacija PFR-a. Sajtovi provajdera i blogovi su samo trag, ne dokaz.

Status: **pročitano** = sadržaj pregledan; **nađeno** = link i verzija potvrđeni, tekst još nije pročitan; **preuzeti** = još nije preuzeto. Datum = datum preuzimanja.

## Propisi

| # | Dokument | Verzija / izmene | URL | Datum | Status |
|---|---|---|---|---|---|
| S1 | Zakon o fiskalizaciji | „Sl. glasnik RS“ br. 153/20, 96/21, 138/22, 80/26 (izmena 2026 potvrđena na PURS stranici) | https://www.purs.gov.rs/eFiskalizacija/zakoni/7775/zakon-o-fiskalizaciji.html | 2026-12-25 | nađeno; pročitati izmenu 80/26 sa pravno-informacioni-sistem.rs |
| S2 | Uredba o obliku i sadržaju registra elemenata EFU, vrstama EFU, načinu korišćenja i odobravanja… | preuzeti broj glasnika | https://www.purs.gov.rs/eFiskalizacija/uredbe/7055/… (pun naziv na stranici „Уредбе“) | 2026-12-25 | nađeno |
| S3 | Pravilnik o vrstama fiskalnih računa, tipovima transakcija, načinima plaćanja, pozivanju na broj drugog dokumenta i pojedinostima ostalih elemenata fiskalnog računa | „Sl. glasnik RS“ br. 31/21, 99/21, 10/22, 49/22, 50/22, 57/22 (kako navodi stranica; proveriti da li postoji novija izmena) | https://www.purs.gov.rs/eFiskalizacija/pravilnici/8275/… | 2026-12-25 | nađeno |
| S4 | Pravilnik o uslovima i proceduri izdavanja i načinu korišćenja bezbednosnog elementa | preuzeti | https://www.purs.gov.rs/eFiskalizacija/pravilnici/7777/… | 2026-12-25 | nađeno; ključan za ADR (g) |
| S5 | Pravilnik o načinu čuvanja i zaštite podataka u internoj memoriji EFU | preuzeti | https://www.purs.gov.rs/eFiskalizacija/pravilnici/7041/… | 2026-12-25 | nađeno; ključan za ADR (h) |
| S6 | Pravilnik o načinu i postupku dostavljanja podataka o izdatim fiskalnim računima PU | preuzeti | https://www.purs.gov.rs/eFiskalizacija/pravilnici/7043/… | 2026-12-25 | nađeno |
| S7 | Pravilnik o načinu provere prijavljenih fiskalnih računa | preuzeti | https://www.purs.gov.rs/eFiskalizacija/pravilnici/7045/… | 2026-12-25 | nađeno |
| S8 | Pravilnik o vrsti i načinu dostavljanja podataka o poslovnom prostoru… i generisanju oznake | preuzeti | https://www.purs.gov.rs/eFiskalizacija/pravilnici/7665/… | 2026-12-25 | nađeno; ključan za model tenant-a |
| S9 | Uredba o delatnostima bez obaveze evidentiranja preko EFU | preuzeti | https://www.purs.gov.rs/eFiskalizacija/uredbe/7053/… | 2026-12-25 | nađeno; nisko |

## Tehnička dokumentacija PU

| # | Dokument | Verzija | URL | Datum | Status |
|---|---|---|---|---|---|
| T1 | Tehnički vodič sa uslovima i karakteristikama elemenata EFU radi odobravanja | stranica PURS ne prikazuje tekst (sadržaj se učitava kao ugrađeni blok); tekuća verzija se vodi u TAP pomoći | https://www.purs.gov.rs/eFiskalizacija/tehnicki-vodic/7161/… | 2026-12-25 | nađeno; tekst čitamo iz TAP pomoći (T2) |
| T2 | TAP pomoć (sandbox): tehnička dokumentacija, koncepti, V-PFR API | TAP 3.22.0.0 | https://tap.sandbox.suf.purs.gov.rs/Help/view/ (sadržaj: `/Help/Home/GetContent?hash=…&file=…`) | 2026-12-25 | u radu (izvod u `requirements-raw.md`) |
| T3 | Tehničko uputstvo za administrativni i tehnički pregled funkcionalnosti ESIR-a ili L-PFR-a | vidi `requirements-raw.md` | TAP pomoć, hash 116828015 | 2026-12-25 | u radu |
| T4 | ESIR upitnik za samoprocenu | — | TAP pomoć, hash 167305760 | 2026-12-25 | u radu |
| T5 | Odobravanje ESIR proizvoda, prenosivo, neprenosivo, za određenu vrstu | — | TAP pomoć, hash 739008788, 1126538075, 30461301 | 2026-12-25 | u radu |
| T6 | Zahtevanje dodatnih sertifikata (.pfx za V-PFR po poslovnom prostoru) | — | TAP pomoć, hash 952709572 | 2026-12-25 | pročitano |
| T7 | Razvojno okruženje za dobavljače (opis, registracija, korišćenje) | — | TAP pomoć, hash 598783764, 1823707607, 143523649 | 2026-12-25 | pročitano |

## Registar i stranice PURS

| # | Dokument | URL | Datum | Status |
|---|---|---|---|---|
| P1 | Registar odobrenih elemenata EFU (HTML tabela, stranice `?position=N`) | https://www.purs.gov.rs/eFiskalizacija/registar-odobrenih-elemenata-efu.html | 2026-12-25 | pročitano (pregled u `registar.md`) |
| P2 | Najčešća pitanja eFiskalizacija | https://www.purs.gov.rs/eFiskalizacija/odgovori_najcesca_pitanja.html | — | preuzeti |
| P3 | Korisnička uputstva | https://www.purs.gov.rs/eFiskalizacija/korisnicka_uputstva.html | — | preuzeti |
| P4 | Novosti (izmene posle 80/26) | https://www.purs.gov.rs/eFiskalizacija/novosti.html | — | preuzeti |

## Referentni provajderi (samo struktura)

Pun spisak stranica i datuma: `reference-api.md`, odeljak „Izvori“.

## Nedostupno iz ovog okruženja

- fiscomm.rs, doc.teron.rs, pos.teron.rs: mreža ih ne dozvoljava.
- octopos.rs: sajt vraća 403.
- Sandbox V-PFR host: mreža ga ne dozvoljava. Otvaramo ga kad stigne .pfx za poslovni prostor.
