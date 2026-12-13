# Fiskalno jezgro (e-most, ESIR klasa Napredni)

Čist TypeScript, bez ekrana i bez zavisnosti u radu. Radi sledeće:
- bira fiskalno mesto po pravilima;
- sastavlja račun do pare;
- razgovara sa PFR-om (V-PFR, a L-PFR kasnije) ili sa Minimax-om;
- vodi stanja, idempotentnost, avanse i outbox događaje.

Izrađeno po `../PROMPT-izrada-jezgra.md`; izgled ekrana dolazi iz e-mosta.

## Upotreba
```ts
import { FiscalService, TaxCoreProvider, MinimaxProvider } from '@e-most/fiskalno-jezgro';
const servis = new FiscalService({ skladiste, outbox, sat, log, podesavanje, magacin,
  emost: new TaxCoreProvider({ skladiste, http, tajne, log, sat, sertifikati }),
  minimax: new MinimaxProvider(minimaxPort) });
await servis.izdaj(zahtev);                       // promet / predračun / avans po pravilima
await servis.refundiraj(pfr, { kljuc, kupac });   // [refundacija] ili [refundacija, kopija] kod gotovine
await servis.zatvoriAvans(porudzbina, { zahtev, poslednji: true }); // [refundacija avansa, konačni]
```
`FiscalService` pruža sledeće metode:
- izdavanje: `izdaj`, `refundiraj`, `kopija`, `storno`;
- avansi: `otvoriAvans`, `dodajUplatu`, `zatvoriAvans`, `vratiAvans`, `uveziAvans`, `obrisiUvezeniLanac`, `avans`;
- održavanje: `proveriKodPU`, `obradiNaCekanju` (pokreće je e-most, npr. na minut), `proveriVezu`;
- lista i stanje: `lista`, `stanjeFiskalizacije`, `zapis`.

## Portovi (implementira e-most)
| Port | Šta |
|---|---|
| `Skladiste` | zapisi, dnevnik (samo dodavanje), stope, lanci; `rezervisiKljuc` atomično (jedinstven ključ); `sacuvaj` sa proverom verzije; `pretrazi` |
| `Outbox` | `racun.fiskalizovan`, `refundacija.izvrsena`, `storno.izvrsen`, `racun.greska`; ključ = PFR broj + vrsta |
| `HttpPort` | mTLS (.p12/.pfx + lozinka), timeout, `HttpGreska.faza` (pre/posle slanja) |
| `SecretStore` | sertifikat, lozinka, PAK po `sertifikatRef` (nikad u kodu ni logu) |
| `CertificateReader`, `Clock`, `Logger` | važi do / JID; vreme; log bez tajni |
| `MinimaxPort` | postojeće izdavanje kroz Minimax, bez promene ponašanja |

Memorijske verzije svih portova i lažni PFR/Minimax: `@e-most/fiskalno-jezgro/testing`.

## Sigurnosna pravila koja kod sprovodi
- **Ključ:** isti ključ i isto telo daju isti zapis i jedan poziv PFR-a. Isti ključ sa drugim telom baca `KLJUC_DRUGO_TELO`.
- **Nepoznat ishod:** ne šalje se ponovo naslepo. Zapis ide na proveru kod PU (`proveriKodPU`). Novo slanje ide tek kad PU potvrdi da račun ne postoji, i to istim RequestId-em.
- **Zapis sa PFR brojem je nepromenljiv.** Ispravka ide samo kroz refundaciju ili storno.
- **Avans se zatvara u dva koraka:** prvo refundacija avansa, pa konačni račun. Ako refundacija ne prođe, konačni se ne šalje.
- **Zalihe se ne skidaju kada:**
  - račun je izdao Minimax;
  - u pitanju je POS, a zalihe vodi Shopify;
  - dokument je kopija, avans, predračun ili obuka.

## Testovi
`npm ci && npm run typecheck && npm test && npm run build`. Testovi rade bez mreže i bez pravih tajni: HTTP ide kroz `LazniHttp`, vreme kroz `PomerljiviSat`.

## Otvoreno (`grep -rn "TODO(" src`)
- **TODO(sandbox), 20:** nazivi polja i putanje TaxCore v3 (`pfr/taxcore-polja.ts`), oblik RequestId-a, odgovor „ne postoji“ (404?), Training u probi, referenca konačnog i plaćanja posle avansa, referenca na račun drugog ESIR-a.
- **TODO(pravno), 6:** osnov oslobođenja, ugostiteljska plaćanja, šifarnik ID kupca, oblik storna, plaćanja refundacije avansa, ID kupca pri zatvaranju avansa.
- **TODO(e-most), 12:**
  - šta Minimax vraća;
  - nazivi redova avansa;
  - outbox u istoj transakciji;
  - zaključavanje originala i lanca u bazi;
  - zbir kao agregat;
  - pragovi i keš stopa;
  - L-PFR agent;
  - zalihe za sajt kad ih vodi Shopify.
- **[potvrditi] od vlasnika** (e-most sesija, 13. 12.):
  - razlog nezatvorenosti avansa;
  - zatvaranje lanca tek po izvodu banke;
  - račun kupca za povraćaj prenosom.

  Starost i zbirovi već postoje (`starostDana`, `zbiroviAvansa`).
