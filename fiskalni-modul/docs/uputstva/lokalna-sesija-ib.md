# Prompt za lokalnu sesiju na Mac-u (IB sa portala PU)

Otvori Claude Desktop na Mac-u → Claude Code → nova **lokalna** sesija, pa nalepi tekst ispod.

---

Radi lokalno na mom Mac-u, u mom Chrome-u. Odgovaraj na srpskom, kratko.

Cilj: na sandbox portalu PU napraviti prijavu za odobrenje ESIR proizvoda (status „Техничка припрема“) i pročitati IB broj. Ništa se ne predaje PU.

1. Otvori https://tap.sandbox.suf.purs.gov.rs → „Пријава на окружење за тестирање“ → „Пријава безбедносним елементом“.
2. Sertifikat: Subject = ime firme, Issuer = „Sandbox SUF Issuing Certificate Authority“ (JID AD7J2TPR). Ako macOS traži Keychain dozvolu, ja upisujem lozinku za Mac i biram Always Allow (prozor zna da bude iza Chrome-a, Cmd+Tab).
3. CAPTCHA štikliram ja. Ne zaobilazi je.
4. Po pomoći portala: „Развојно окружење“ → „Моје пријаве за одобрење“. Ako ekran izgleda drugačije, napravi screenshot i opiši; ne izmišljaj nazive.
5. Ako proizvod ne postoji: „Додај нови производ“ → ЕСИР → naziv „eMost ESIR“ (pitaj me pre klika) → „Додај“.
6. „Започни ново одобрење“ → ЕСИР, taj proizvod, verzija 1.0.0 → „Започни“ (pitaj me pre klika).
7. Pročitaj IB broj iz liste i javi mi ga.

Ne popunjavaj tehnički ni administrativni deo, ne šalji ništa PU, ne traži lozinke/PAK/.pfx u chatu, ne menjaj ništa drugo na portalu.
