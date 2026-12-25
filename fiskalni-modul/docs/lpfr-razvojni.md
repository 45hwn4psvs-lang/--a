# Razvojni L-PFR (Development E-SDC): kako ga ESIR koristi za test

Stanje: 2026-12-25. Izvor: TAP sandbox help (keširane stranice). Ništa nije pozvano na samom Razvojnom L-PFR-u (nemamo URL instance). Ono što nema citat označeno je **UNVERIFIED** ili kao zaključak.

## 1. Ukratko

- Razvojni L-PFR je **hostovan servis**, ne program za instalaciju. Instance se vide na Developer Portalu, svaka ima svoj URL sa tokenom.
  - „Development E-SDCs are provided as a web service to all POS vendors“ ([Developing an ESDC][dev])
- **Download: ne postoji link** u pregledanim stranicama. Da nigde nema downloadable verzije je UNVERIFIED.
- **OS/runtime: nema zahteva** za sam L-PFR (zaključak iz web servisa). Klijentu treba samo HTTP, pa radi i headless na Linux/Docker ako mreža dozvoljava host.
- **Hardver i smart card nisu potrebni:** „without obtaining any E-SDC (software of physical device) or Secure Element smart card“ ([Development E-SDC][dev-esdc])
- Koristi se za testiranje ESIR-a, ne L-PFR-a: „Dev E-SDCs are used to test only POS devices, not E-SDCs.“ ([Dev-ESDC][dev-use])

## 2. Obaveza za naš uzorak

- ESIR mora moći da radi sa L-PFR (osim internet prodavnice): „Сваки ЕСИР производ мора имати могућност рада са Л-ПФР сервисом“ ([Подржани типови ПФР-а][tipovi])
- Za uzorak: „он мора да потпише минимум један рачун Л-ПФРом“ ([Ручно тестирање ЕСИР производа][esir-test])
- Razvojni L-PFR je namenjen i odobrenju: „користи се за развој, тестирање, и одобрење ЕСИР решења“ ([Развојни Л-ПФР][rlpfr])

## 3. Pristup i Security Element

1. Login na sandbox portal glavnim sertifikatom za dobavljače (`.pfx`), uz instalirane RCA i ICA: „мораћете да инсталирате RCA и ICA сертификате, као и главни сертификат за добављаче (pfx)“ ([Развојно окружење][env])
2. Developer Portal (Развојно окружење) → **Развојни Л-ПФР** (DevESDC). Broj instanci zavisi od broja izdatih glavnih sertifikata.
3. Za instancu portal prikazuje: URL sa tokenom, JID (UID), PIN, datum aktivacije i akcije ([Развојни Л-ПФР][rlpfr]).
4. Akcije: **Уметни картицу** (Insert Card), **Извади картицу** (Remove Card), **Ресетуј бројач ПИН-а**.

**Da li postojeći sandbox `.pfx` može da se koristi?**

- Za **login na portal**: da, ako je to glavni sertifikat za dobavljače (citat iznad). Prema [sandbox dokazu](dokazi/sandbox-2026-12-25.md) naš glavni sertifikat radi prema V-PFR-u.
- Kao **Security Element za potpis na L-PFR-u**: ne učitava se. Security Element je simuliran u servisu (virtuelna kartica). To je zaključak iz opisa portala.
- Kao **client certificate u pozivima ka L-PFR-u**: ne treba. „E-SDC does not require client authentication.“ ([Create Invoice][inv])
- PIN za instancu čita se sa portala. PFX password i PAK nisu PIN. Da je PIN instance drugačiji od PIN-a neke fizičke kartice je UNVERIFIED.

## 4. Local HTTP API (protokol v3)

**Base URL:** URL instance sa portala, do `/api/v3`. Primeri iz dokumentacije (formati se razlikuju):

- `http://devesdc.sandbox.suf.purs.gov.rs:8888/<token>/api` ([Environments][envs]; samo primer)
- `http://devesdc.ft1.test.taxcore.dti.rs/<token>/api/v3/pin` ([Dev-ESDC][dev-use]; generički primer)
- fizički E-SDC: `http://<ip>:<port>/api/v3/...`

Token u URL-u je jedina zaštita pristupa. Čuvati ga kao tajnu (ne u repo, ne u log). URL ne hard-kodirati: „URLs and names in your documentation, code and UI should not be hardcoded“ ([Get Status][status])

v4 nije za Srbiju: „v4 protocol is currently deployed only in the Eswatini tax jurisdiction“ ([POS to SDC Protocol][proto])

| Namena | Method i path | Napomena |
|---|---|---|
| Attention | `GET /api/v3/attention` | HTTP 200, bez tela zahteva |
| Status | `GET /api/v3/status` | `Accept: application/json` |
| Environment | `GET /api/v3/environment-parameters` | [Get Environment Parameters][envp] |
| PIN | `POST /api/v3/pin` | telo su 4 cifre kao plain text |
| Invoice | `POST /api/v3/invoices` | isti request model kao V-PFR |
| Read-back | `GET /api/v3/invoices/{requestId}` | nije nađen: `null` |

**Attention** se šalje pre PIN i invoice: „Only if a valid response is received should the POS immediately send the next command.“ ([Attention][att])

**Status** (polja bitna za ESIR): `isPinRequired`, `auditRequired`, `sdcDateTime`, `lastInvoiceNumber`, `uid`, `taxCoreApi`, `supportedLanguages`, `currentTaxRates`, `allTaxRates`, `gsc`, `mssc` ([Get Status][status]).

- `isPinRequired`: „If PIN is not entered, or if a wrong PIN is entered in the previous attempt“ → `true`.
- `auditRequired`: „Audit is required if the Total Amount of all invoices is 75% or more of the Maximum Limit.“

**PIN** ([Verify PIN][pin]):

- Headers: `Accept` i `Content-Type: application/json`, iako je telo plain text.
- Format: „PIN can contain only 4 ASCII digits 0-9.“
- Odgovor je string: `"0100"` OK, `"2100"` pogrešan PIN, `"2110"` kartica zaključana, `"1300"` nema kartice, `"2210"` potreban audit, `"2400"` SDC nije konfigurisan, `"2806"` loš format.
- PIN se pamti: „until the smart card is removed from the reader or the E-SDC is switched off.“
- Na grešku ponovo tražiti PIN: „if POS receives the error code "1500" during its regular operation, it must use this service again“

**Invoice** ([Create Invoice][inv]):

- Headers: `Accept`, `Content-Type`, `RequestId` (opciono, max 32), `Accept-Language` (nepodržan jezik: HTTP 406). Bez `PAC`.
- `labels` se uzimaju iz `currentTaxRates`, nikad zakucane.

**Read-back** ([Get Last Signed Invoice][last]): „It is used in case POS did not get a response from E-SDC“. Svrha je odluka da li ponoviti zahtev. Da li Razvojni L-PFR odbacuje duplikat `RequestId` je UNVERIFIED. Ne oslanjati se na to (V-PFR ga ne odbacuje, E-06 u dokazu).

## 5. Razlike u odnosu na V-PFR v3

| Tema | V-PFR | L-PFR / Razvojni L-PFR |
|---|---|---|
| Lokacija | `https://vsdc.sandbox.suf.purs.gov.rs` | URL instance sa portala |
| Auth | mutual TLS (client certificate) | bez client auth; token u URL-u (Dev) |
| Header `PAC` | obavezan uz PFX | ne šalje se („only for V-SDC“) |
| PIN endpoint | N/A (smart card PIN traži OS) | `POST /api/v3/pin` |
| Status polja | osnovna | dodatno `isPinRequired`, `auditRequired`, `lastInvoiceNumber`, podaci o uređaju |
| Offline | ne radi bez interneta | fizički L-PFR potpisuje offline |
| Audit | nema ga na strani ESIR-a | remote/local audit radi E-SDC |

- Offline: Razvojni L-PFR je hostovan, pa ESIR-u za njega treba internet. Njime se ne može testirati pad internet veze prema samom L-PFR-u (zaključak).
- Transport: „Communication between POS and E-SDC available on local machine or on the LAN must be safeguarded using network-level security.“ ([Client Authentication][cauth])
- Audit na Razvojnom L-PFR-u (da li se simulira `auditRequired`/`2210`, i kada računi stižu u TaxCore) je UNVERIFIED.
- Audit nema ESIR endpoint u ovom protokolu. ESIR treba da obradi `auditRequired` i `2210`: „No additional invoices can be signed before the audit (local or remote) is completed“ ([Verify PIN][pin])

## 6. Limiti

- Dev instanca: „Ако случајно унесете погрешан ПИН више од 5 пута, Ваша Л-ПФР инстанца ће бити блокирана.“ ([Развојни Л-ПФР][rlpfr]) Brojač se vidi i resetuje na portalu.
- Prava kartica je strožija: zaključava se posle „5 узастопних погрешних уноса ПИН-а“ i mora se opozvati ([Проблеми са паметном картицом][card])
- ESIR zato ne sme automatski ponavljati PIN posle `2100` (naša preporuka).
- Rate limit, trajanje tokena i istek instance: UNVERIFIED.

## 7. Koraci do prvog potpisanog uzorka

1. Na portalu otvoriti Razvojni Л-ПФР, kopirati URL i PIN, kliknuti **Уметни картицу**.
2. Dozvoliti host i port iz URL-a u mreži okruženja.
3. Pozvati (`$BASE` je URL do `/api/v3`, `$PIN` iz okruženja):

```sh
curl -i "$BASE/attention"
curl -s -H 'Accept: application/json' "$BASE/status"
curl -s -X POST -H 'Accept: application/json' -H 'Content-Type: application/json' \
  --data "$PIN" "$BASE/pin"            # očekivano "0100"
curl -s -X POST -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -H "RequestId: $RID" --data @invoice.json "$BASE/invoices"
curl -s -H 'Accept: application/json' "$BASE/invoices/$RID"
```

Za `invoice.json` koristiti `invoiceType: "Training"` za probu. Koji `invoiceType` PU prihvata kao uzorak proveriti u pravilima za uzorke (UNVERIFIED ovde).

**Ovaj Linux container (2026-12-25):** HTTPS ka `devesdc.sandbox.suf.purs.gov.rs:443` odbio je agent proxy (403, mrežna podešavanja). `http://` poziv nije stigao do hosta (DNS se ne razrešava direktno). Port 8888 i stvarni host iz portala nisu probani.

[dev]: https://tap.sandbox.suf.purs.gov.rs/Help/view/131140990/Developing-an-ESDC/en-US
[dev-esdc]: https://tap.sandbox.suf.purs.gov.rs/Help/view/459408694/Development-E%2DSDC/en-US
[dev-use]: https://tap.sandbox.suf.purs.gov.rs/Help/view/440581436/Dev%2DESDC/en-US
[rlpfr]: https://tap.sandbox.suf.purs.gov.rs/Help/view/110573296/%D0%A0%D0%B0%D0%B7%D0%B2%D0%BE%D1%98%D0%BD%D0%B8-%D0%9B%2D%D0%9F%D0%A4%D0%A0/sr-Cyrl-RS
[tipovi]: https://tap.sandbox.suf.purs.gov.rs/Help/view/1877418676/%D0%9F%D0%BE%D0%B4%D1%80%D0%B6%D0%B0%D0%BD%D0%B8-%D1%82%D0%B8%D0%BF%D0%BE%D0%B2%D0%B8-%D0%9F%D0%A4%D0%A0%2D%D0%B0/sr-Cyrl-RS
[esir-test]: https://tap.sandbox.suf.purs.gov.rs/Help/view/315073598/%D0%A0%D1%83%D1%87%D0%BD%D0%BE-%D1%82%D0%B5%D1%81%D1%82%D0%B8%D1%80%D0%B0%D1%9A%D0%B5-%D0%95%D0%A1%D0%98%D0%A0-%D0%BF%D1%80%D0%BE%D0%B8%D0%B7%D0%B2%D0%BE%D0%B4%D0%B0/sr-Cyrl-RS
[env]: https://tap.sandbox.suf.purs.gov.rs/Help/view/158067203/%D0%A0%D0%B0%D0%B7%D0%B2%D0%BE%D1%98%D0%BD%D0%BE-%D0%BE%D0%BA%D1%80%D1%83%D0%B6%D0%B5%D1%9A%D0%B5-%D0%B7%D0%B0-%D0%B4%D0%BE%D0%B1%D0%B0%D0%B2%D1%99%D0%B0%D1%87%D0%B5/sr-Cyrl-RS
[envs]: https://tap.sandbox.suf.purs.gov.rs/Help/view/1432535267/Identification-of-Environments-and-Important-Endpoints/en-US
[proto]: https://tap.sandbox.suf.purs.gov.rs/Help/view/10567463/POS-to-SDC-Protocol/en-US
[envp]: https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Environment-Parameters/en-US
[att]: https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Attention/en-US
[status]: https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Status/en-US
[pin]: https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Verify-PIN/en-US
[inv]: https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Create-Invoice/en-US
[last]: https://tap.sandbox.suf.purs.gov.rs/Help/view/148373445/Get-Last-Signed-Invoice/en-US
[cauth]: https://tap.sandbox.suf.purs.gov.rs/Help/view/502998965/Client-Authentication/en-US
[card]: https://tap.sandbox.suf.purs.gov.rs/Help/view/240392466/%D0%9F%D1%80%D0%BE%D0%B1%D0%BB%D0%B5%D0%BC%D0%B8-%D1%81%D0%B0-%D0%BF%D0%B0%D0%BC%D0%B5%D1%82%D0%BD%D0%BE%D0%BC-%D0%BA%D0%B0%D1%80%D1%82%D0%B8%D1%86%D0%BE%D0%BC,-%D0%9F%D0%98%D0%9D%2D%D0%BE%D0%BC-%D0%B8%D0%BB%D0%B8-%D1%81%D0%B5%D1%80%D1%82%D0%B8%D1%84%D0%B8%D0%BA%D0%B0%D1%82%D0%BE%D0%BC/sr-Cyrl-RS
