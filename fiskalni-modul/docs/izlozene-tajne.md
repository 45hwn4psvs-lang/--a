# Evidencija izloženih tajni

Ovde se beleži svaka tajna koja je završila na mestu gde ne sme (chat, log, mejl, repo).
**Vrednosti se ovde nikada ne upisuju**, samo šta je izloženo, gde i šta je urađeno.

| Datum | Šta | Okruženje | Gde je izloženo | Rizik | Mera |
|---|---|---|---|---|---|
| 2026-12-25 | Lozinka i PAK glavnog PFX sertifikata za dobavljače (JID se vodi u portalu) | Sandbox (TAP razvojno okruženje) | Zalepljeno u chat sesiju sa asistentom | Nizak: sam .pfx fajl nije podeljen, sertifikat važi samo za sandbox | Vrednosti se ne ponavljaju i ne upisuju u kod. Za V-PFR se traži poseban .pfx za poslovni prostor (vidi dole). Opoziv glavnog sertifikata nije planiran; ponovo proceniti ako se .pfx fajl ikada podeli. |
| 2026-12-25 | Sam glavni .pfx fajl („DeveloperAuthenticationCertificate“) uz RCA i ICA | Sandbox | Otpremljen u cloud sesiju (van repoa, fajl samo za čitanje) | Srednji za sandbox: fajl + lozinka + PAK su sada zajedno u istoj sesiji. Isti sertifikat služi za prijavu na portal kroz koji se kasnije predaje zahtev za odobrenje. | Fajl se ne commit-uje (.gitignore). Ne otvaramo ga lozinkom iz chata. Pre faze 4 (zahtev za odobrenje) pitati PU za novi glavni sertifikat ili opoziv ovog (UNVERIFIED da li je moguće). |

## Pravila (iz povelje projekta)

- Sertifikati, lozinke, PAK i API ključevi se nikada ne lepe u chat, ne loguju i ne commit-uju.
- Prenos u okruženje ide dogovorenim bezbednim putem, šifrovano po tenant-u.
- Produkcijski sertifikat obveznika ne čuvamo ako to nije neophodno i dozvoljeno (ADR (g), UNVERIFIED šta je dozvoljeno).

## Koji sertifikat za šta

Izvor: TAP sandbox pomoć, stranica „Захтевање додатних сертификата“ (hash 952709572), preuzeto 2026-12-25.

- **Glavni sertifikat za dobavljače** stiže mejlom posle registracije. Služi za prijavu na portal i razvojno okruženje.
- **Dodatni sertifikat u obliku .pfx fajla** izdaje se za određeni poslovni prostor dobavljača. Po pomoći on „omogućava autentifikaciju između ESIR proizvoda i V-PFR servisa“.
- Da li i glavni sertifikat radi prema sandbox V-PFR-u: **UNVERIFIED**. Pomoć to ne navodi. Radimo sa dodatnim .pfx-om.

## Javni CA sertifikati sandbox-a (nisu tajne)

- Sandbox SUF RCA: važi 2021-06-01 do 2041-05-31, SHA-256 `EE:32:1D:C6:61:30:E5:60:37:2A:62:E8:E6:87:DE:3C:6E:D2:CF:41:AC:91:B0:9E:E8:D5:37:E8:19:DF:A8:10`
- Sandbox SUF Issuing CA 1 (izdao RCA): važi 2021-06-10 do 2031-06-09, SHA-256 `27:29:6C:B8:50:03:3B:B9:BA:69:B9:1E:39:7F:E7:5C:B8:59:26:3C:C5:9A:E2:17:46:97:1B:A1:FA:58:AA:A0`
