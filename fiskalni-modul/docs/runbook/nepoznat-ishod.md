# Runbook: račun nepoznatog ishoda i blokirana prodaja

Važi za ESIR 1.0.0. Ručno razrešavanje kroz API ne postoji (pregled 6, odluka koordinatora).

## Kada se koristi
- Alarm `potrebna_rucna_intervencija`, ili API vraća 409 `sale_blocked_needs_operator`.
- Zapis je u RECONCILING / OUTCOME_UNKNOWN, a GET po RequestId kod PFR-a trajno ne odgovara.

## Pravila
1. **Nikad ne izdati račun ponovo ručno** (ni drugim ESIR-om, ni promenom `order_ref`). To pravi dva računa.
2. Ne menjati sertifikat, JID ni PFR URL dok postoje nerazrešeni zapisi (servis to i odbija: 409 `unresolved_receipts`).

## Koraci
1. U alarmu pročitati `receipt_id`, prodajno mesto i sve RequestId pokušaja (`GET /v1/receipts/:id`).
2. Proveriti uzrok zašto GET ne radi: mreža do PFR-a, istekao ili opozvan sertifikat (stari sertifikat mora ostati dostupan servisu), PAC, status V-PFR-a (`GET /v1/status`).
3. Otkloniti uzrok. Worker sam ponavlja GET (naknadna provera +15 min, +24 h, zatim dnevno). Kad PFR odgovori:
   - NADJEN → zapis postaje FISCALIZED, prodaja se oslobađa;
   - dva puta NE_POSTOJI za zapis koji nikad nije mogao biti potpisan → zapis prelazi u NOT_FISCALIZED i prodaja se šalje ponovo;
   - zapis sa mogućim potpisom (odgovor izgubljen posle slanja) se ne zatvara sam: naknadna provera se ponavlja dnevno, bez kraja. Posle 3 čista NE_POSTOJI u ≥24 h zatvara se samo zapis bez mogućeg potpisa.
4. Ako GET ni posle otklanjanja uzroka ne radi (npr. sertifikat opozvan bez kopije): obratiti se PU (budiefiskalizovan@purs.gov.rs) sa JID-om, RequestId-evima i vremenima pokušaja, i tražiti potvrdu da li je račun potpisan. Odgovor PU upisati u tiket. Promenu u bazi radi samo administrator, uz drugu osobu koja proverava, i uz zapis u žurnal; to je van API-ja i van verzije 1.0.0.
5. Kupca obavestiti da račun stiže naknadno. Novac ne vraćati dok se ishod ne zna.
