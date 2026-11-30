# KNX plan pametne kuće

Alat koji iz jednostavnog opisa prostorija pravi kompletan plan grupnih adresa
i fajlove spremne za uvoz u ETS.

## Upotreba

1. Uredi `knx/plan.toml`: za svaku prostoriju navedi `id`, `naziv` i funkcije
   (`svetla`, `dimeri`, `roletne`, `grejanje`, `prisustvo`, `vlaznost`, `kontakti`).
2. Pokreni:

   ```
   python3 knx/ga_generator.py knx/plan.toml
   ```

3. U ETS-u: otvori projekat, panel **Group Addresses**, desni klik na koren,
   **Import Group Addresses**, izaberi `knx/out/grupne_adrese.xml`.

Fajl `grupne_adrese.xml` nosi i DPT tipove i opise, pa je on preporučen.
CSV varijanta (`grupne_adrese.csv`, format 3/1, separator `;`) postoji za
starije verzije ETS-a i ne sadrži DPT tipove. `grupne_adrese.md` je pregledna
tabela za dokumentaciju i za elektroinstalatera.

Projekat u ETS-u mora biti podešen na trostepenu strukturu grupnih adresa
(Project settings, Group Address style: Three Level).

## Konvencija adresa

```
Glavna/Srednja/Pod
  Glavna  = funkcija
  Srednja = vrsta komande ili statusa
  Pod     = id_prostorije * 10 + redni_broj_uređaja (0-9)
```

| Glavna | Funkcija  | Srednje grupe |
|---|---|---|
| 0 | Svetla    | 0 uključi, 1 status, 2 dim relativno, 3 dim %, 4 status % |
| 1 | Roletne   | 0 gore/dole, 1 stop, 2 pozicija %, 3 status poz., 4 lamele %, 5 status lamela |
| 2 | Grejanje  | 0 stvarna temp., 1 zadata temp., 2 HVAC režim, 3 ventil %, 4 status |
| 3 | Senzori   | 0 prisustvo, 1 lux, 2 vlažnost, 3 kontakti prozora/vrata |
| 4 | Centralno | 0 centralne komande, 1 scene, 2 vremenska stanica |

Primer: prostorija `id = 1` (Dnevna soba), treći uređaj u grupi svetala je
dimer `Trpezarija`:

| Adresa | Značenje |
|---|---|
| 0/0/12 | uključi/isključi |
| 0/1/12 | status uključeno |
| 0/2/12 | relativno dimovanje (taster) |
| 0/3/12 | apsolutna vrednost 0-100 % |
| 0/4/12 | status 0-100 % |

Prednost ove šeme: iz same adrese se vidi prostorija i uređaj, a sve komande
jednog uređaja dele isti pod-broj u različitim srednjim grupama.

## Ograničenja

- `id` prostorije od 1 do 24 (podgrupa ide najviše do 255).
- Najviše 10 svetala i dimera zajedno, 10 roletni i 10 kontakata po prostoriji.
- Jedan termostat po prostoriji. Ako soba ima dva kruga grejanja, napravi dve
  prostorije (na primer "Dnevna soba zona 1" i "Dnevna soba zona 2").

## Sledeći koraci

- Dodeljivanje fizičkih adresa i izbor uređaja (aktuatori, tasteri, termostati).
- Povezivanje objekata uređaja sa grupnim adresama u ETS-u.
- Integracija: Home Assistant `knx:` konfiguracija ili sopstveni servis preko
  xknx biblioteke mogu se generisati iz istog `plan.toml`.
