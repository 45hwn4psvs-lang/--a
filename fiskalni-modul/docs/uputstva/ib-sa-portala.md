# Kako dobiti IB prijave za odobrenje ESIR-a (sandbox portal)

Adresa: https://tap.sandbox.suf.purs.gov.rs

Šta treba: Mac, Safari ili Chrome, sertifikat `AD7J2TPR-DeveloperAuthenticationCertificate.pfx` i lozinka iz mejla PU.

1. Ako sertifikat još nije u Keychain-u: dupli klik na `.pfx` → Keychain „login“ → upiši lozinku iz mejla PU.
2. Otvori adresu → prijava **sertifikatom** → izaberi sertifikat AD7J2TPR → štikliraj CAPTCHA.
3. Otvori stranicu **Моје пријаве за одобрење**.
4. **Додај нови производ** → vrsta **ЕСИР** → naziv (predlog: `eMost ESIR`; vidi se u javnom registru) → **Додај**.
5. **Започни ново одобрење** → Врста производа: **ЕСИР**, Назив производа: tvoj proizvod, Верзија софтвера: **1.0.0** → **Започни**.
6. U listi se pojavi prijava sa **IB brojem** i statusom **Техничка припрема**. Pošalji IB (nije tajna).

Ništa se ne predaje PU dok se ne pošalje zahtev; prijava ostaje u tehničkoj pripremi.
Izvor koraka: TAP pomoć „Почетак пријаве за одобрења ЕСИР производа“ (2026-12-25).
