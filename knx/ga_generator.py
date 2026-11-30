#!/usr/bin/env python3
"""Generator KNX grupnih adresa za pametnu kuću.

Čita plan.toml (prostorije i funkcije) i pravi fajlove za ETS:

  out/grupne_adrese.xml  ETS uvoz, XML sa DPT tipovima i opisima   <- preporučeno
  out/grupne_adrese.csv  ETS uvoz, CSV format "3/1" (bez DPT tipova)
  out/grupne_adrese.md   pregledna tabela za dokumentaciju

Koristi samo standardnu biblioteku (Python 3.11+ zbog tomllib).

Upotreba:
  python3 knx/ga_generator.py knx/plan.toml
  python3 knx/ga_generator.py knx/plan.toml --check      # samo validacija
"""

from __future__ import annotations

import argparse
import csv
import sys
import tomllib
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path

# --------------------------------------------------------------------------
# Konvencija grupnih adresa
# --------------------------------------------------------------------------

MAX_ROOM_ID = 24          # 24*10 + 9 = 249 <= 255
DEVICES_PER_ROOM = 10     # podgrupa = id_prostorije*10 + redni_broj (0-9)

MAIN_GROUPS = {
    0: "Svetla",
    1: "Roletne",
    2: "Grejanje",
    3: "Senzori",
    4: "Centralno",
}

# (glavna, srednja) -> (naziv, podrazumevani DPT)
MIDDLE_GROUPS = {
    (0, 0): ("Uključi/isključi", "DPST-1-1"),
    (0, 1): ("Status uključeno", "DPST-1-1"),
    (0, 2): ("Dimovanje relativno", "DPST-3-7"),
    (0, 3): ("Dimovanje apsolutno %", "DPST-5-1"),
    (0, 4): ("Status dimovanja %", "DPST-5-1"),
    (1, 0): ("Gore/dole", "DPST-1-8"),
    (1, 1): ("Stop / korak lamela", "DPST-1-7"),
    (1, 2): ("Pozicija %", "DPST-5-1"),
    (1, 3): ("Status pozicije %", "DPST-5-1"),
    (1, 4): ("Lamele %", "DPST-5-1"),
    (1, 5): ("Status lamela %", "DPST-5-1"),
    (2, 0): ("Stvarna temperatura", "DPST-9-1"),
    (2, 1): ("Zadata temperatura", "DPST-9-1"),
    (2, 2): ("Režim rada HVAC", "DPST-20-102"),
    (2, 3): ("Upravljačka vrednost ventila %", "DPST-5-1"),
    (2, 4): ("Status grejanja", "DPST-1-1"),
    (3, 0): ("Prisustvo", "DPST-1-18"),
    (3, 1): ("Osvetljenost lux", "DPST-9-4"),
    (3, 2): ("Vlažnost %", "DPST-9-7"),
    (3, 3): ("Kontakt prozora/vrata", "DPST-1-19"),
    (4, 0): ("Centralne komande", None),
    (4, 1): ("Scene", "DPST-18-1"),
    (4, 2): ("Vremenska stanica", None),
}

# Fiksne centralne adrese: (srednja, pod, naziv, DPT, opis)
CENTRAL_COMMANDS = [
    (0, 0, "Sve svetla isključi", "DPST-1-1", "1 = isključi sva svetla u kući"),
    (0, 1, "Sve roletne gore/dole", "DPST-1-8", "0 = gore, 1 = dole"),
    (0, 2, "Sve roletne stop", "DPST-1-7", "Stop ili korak lamela"),
    (0, 3, "Prisutan/odsutan", "DPST-1-1", "1 = niko kod kuće (režim odsutnosti)"),
    (0, 4, "Noćni režim", "DPST-1-1", "1 = noć (prigušena svetla, roletne dole)"),
    (0, 5, "Grejanje: režim za sve sobe", "DPST-20-102", "Comfort/Standby/Night/Frost za sve termostate"),
]

WEATHER_STATION = [
    (2, 0, "Temperatura spolja", "DPST-9-1", "°C"),
    (2, 1, "Brzina vetra", "DPST-9-5", "m/s"),
    (2, 2, "Kiša", "DPST-1-2", "1 = pada kiša"),
    (2, 3, "Osvetljenost spolja", "DPST-9-4", "lux"),
    (2, 4, "Dan/noć", "DPST-1-24", "0 = dan, 1 = noć"),
    (2, 5, "Alarm vetar", "DPST-1-5", "1 = jak vetar, roletne gore i blokiraj"),
]


@dataclass(frozen=True)
class GroupAddress:
    main: int
    middle: int
    sub: int
    name: str
    dpt: str | None
    description: str = ""

    @property
    def address(self) -> str:
        return f"{self.main}/{self.middle}/{self.sub}"


# --------------------------------------------------------------------------
# Učitavanje i validacija plana
# --------------------------------------------------------------------------

LIST_KEYS = ("svetla", "dimeri", "roletne", "kontakti")


def fail(msg: str) -> None:
    print(f"GREŠKA: {msg}", file=sys.stderr)
    sys.exit(1)


def load_plan(path: Path) -> dict:
    with path.open("rb") as f:
        plan = tomllib.load(f)

    rooms = plan.get("prostorije", [])
    if not rooms:
        fail("plan nema nijednu [[prostorije]] sekciju")

    seen_ids: set[int] = set()
    for room in rooms:
        rid = room.get("id")
        name = room.get("naziv")
        if not isinstance(rid, int) or not (1 <= rid <= MAX_ROOM_ID):
            fail(f"prostorija {name!r}: id mora biti ceo broj 1-{MAX_ROOM_ID}, dobijeno {rid!r}")
        if rid in seen_ids:
            fail(f"prostorija {name!r}: id {rid} je već iskorišćen")
        seen_ids.add(rid)
        if not name:
            fail(f"prostorija id={rid}: nedostaje 'naziv'")
        for key in LIST_KEYS:
            items = room.get(key, [])
            if not isinstance(items, list) or not all(isinstance(x, str) for x in items):
                fail(f"prostorija {name!r}: '{key}' mora biti lista stringova")
        lights = len(room.get("svetla", [])) + len(room.get("dimeri", []))
        if lights > DEVICES_PER_ROOM:
            fail(f"prostorija {name!r}: najviše {DEVICES_PER_ROOM} svetla+dimera, ima {lights}")
        for key in ("roletne", "kontakti"):
            if len(room.get(key, [])) > DEVICES_PER_ROOM:
                fail(f"prostorija {name!r}: najviše {DEVICES_PER_ROOM} stavki u '{key}'")
    return plan


# --------------------------------------------------------------------------
# Generisanje adresa
# --------------------------------------------------------------------------

def ga(main: int, middle: int, sub: int, name: str, description: str = "",
       dpt: str | None = None) -> GroupAddress:
    if dpt is None:
        dpt = MIDDLE_GROUPS[(main, middle)][1]
    return GroupAddress(main, middle, sub, name, dpt, description)


def generate(plan: dict) -> list[GroupAddress]:
    out: list[GroupAddress] = []

    for room in plan["prostorije"]:
        rid, rname = room["id"], room["naziv"]
        base = rid * DEVICES_PER_ROOM

        # Svetla: on/off kanali, pa dimovani kanali, deljeni redni brojevi 0-9
        idx = 0
        for dev in room.get("svetla", []):
            n = f"{rname} - {dev}"
            out.append(ga(0, 0, base + idx, n, "Uključi/isključi"))
            out.append(ga(0, 1, base + idx, n, "Povratna informacija aktuatora"))
            idx += 1
        for dev in room.get("dimeri", []):
            n = f"{rname} - {dev}"
            out.append(ga(0, 0, base + idx, n, "Uključi/isključi (dimer)"))
            out.append(ga(0, 1, base + idx, n, "Povratna informacija aktuatora"))
            out.append(ga(0, 2, base + idx, n, "Relativno dimovanje sa tastera"))
            out.append(ga(0, 3, base + idx, n, "Zadata vrednost 0-100 %"))
            out.append(ga(0, 4, base + idx, n, "Status 0-100 %"))
            idx += 1

        # Roletne / žaluzine
        for i, dev in enumerate(room.get("roletne", [])):
            n = f"{rname} - {dev}"
            out.append(ga(1, 0, base + i, n, "Dugi pritisak: gore/dole"))
            out.append(ga(1, 1, base + i, n, "Kratki pritisak: stop ili korak lamela"))
            out.append(ga(1, 2, base + i, n, "Zadata pozicija 0-100 %"))
            out.append(ga(1, 3, base + i, n, "Status pozicije"))
            out.append(ga(1, 4, base + i, n, "Zadata pozicija lamela (samo žaluzine)"))
            out.append(ga(1, 5, base + i, n, "Status lamela"))

        # Grejanje: jedan termostat po prostoriji
        if room.get("grejanje"):
            out.append(ga(2, 0, base, rname, "Izmerena temperatura sa termostata"))
            out.append(ga(2, 1, base, rname, "Zadata temperatura (setpoint)"))
            out.append(ga(2, 2, base, rname, "1 Comfort, 2 Standby, 3 Night, 4 Frost"))
            out.append(ga(2, 3, base, rname, "PI izlaz ka aktuatoru ventila"))
            out.append(ga(2, 4, base, rname, "1 = grejanje aktivno"))

        # Senzori
        if room.get("prisustvo"):
            out.append(ga(3, 0, base, rname, "Senzor prisustva"))
            out.append(ga(3, 1, base, rname, "Osvetljenost sa senzora prisustva"))
        if room.get("vlaznost"):
            out.append(ga(3, 2, base, rname, "Relativna vlažnost"))
        for i, dev in enumerate(room.get("kontakti", [])):
            out.append(ga(3, 3, base + i, f"{rname} - {dev}", "1 = otvoreno"))

    # Centralno
    for mid, sub, name, dpt, desc in CENTRAL_COMMANDS:
        out.append(ga(4, mid, sub, name, desc, dpt))

    central = plan.get("centralno", {})
    scenes = central.get("scene", [])
    if scenes:
        listing = ", ".join(f"{i + 1} = {s}" for i, s in enumerate(scenes))
        out.append(ga(4, 1, 0, "Scene - cela kuća", f"Broj scene: {listing}"))
    if central.get("vremenska_stanica"):
        for mid, sub, name, dpt, desc in WEATHER_STATION:
            out.append(ga(4, mid, sub, name, desc, dpt))

    out.sort(key=lambda g: (g.main, g.middle, g.sub))
    seen: set[str] = set()
    for g in out:
        if g.address in seen:
            fail(f"duplirana adresa {g.address} ({g.name})")
        seen.add(g.address)
    return out


# --------------------------------------------------------------------------
# Izlazni formati
# --------------------------------------------------------------------------

def range_bounds(main: int, middle: int | None = None) -> tuple[int, int]:
    """ETS XML izvoz označava opseg grupe 16-bitnom vrednošću adrese."""
    if middle is None:
        start, end = main * 2048, main * 2048 + 2047
    else:
        start = main * 2048 + middle * 256
        end = start + 255
    return max(start, 1), end  # 0/0/0 nije dozvoljena adresa


def write_xml(gas: list[GroupAddress], path: Path) -> None:
    ns = "http://knx.org/xml/ga-export/01"
    ET.register_namespace("", ns)
    root = ET.Element(f"{{{ns}}}GroupAddress-Export")

    mains = sorted({g.main for g in gas})
    for m in mains:
        s, e = range_bounds(m)
        m_el = ET.SubElement(root, f"{{{ns}}}GroupRange",
                             Name=MAIN_GROUPS[m], RangeStart=str(s), RangeEnd=str(e))
        middles = sorted({g.middle for g in gas if g.main == m})
        for mid in middles:
            s, e = range_bounds(m, mid)
            mid_el = ET.SubElement(m_el, f"{{{ns}}}GroupRange",
                                   Name=MIDDLE_GROUPS[(m, mid)][0],
                                   RangeStart=str(s), RangeEnd=str(e))
            for g in gas:
                if g.main == m and g.middle == mid:
                    attrs = {"Name": g.name, "Address": g.address}
                    if g.dpt:
                        attrs["DPTs"] = g.dpt
                    if g.description:
                        attrs["Description"] = g.description
                    ET.SubElement(mid_el, f"{{{ns}}}GroupAddress", **attrs)

    tree = ET.ElementTree(root)
    ET.indent(tree, space="  ")
    with path.open("wb") as f:
        f.write(b'<?xml version="1.0" encoding="utf-8"?>\n')
        tree.write(f, encoding="utf-8", xml_declaration=False)


def write_csv(gas: list[GroupAddress], path: Path) -> None:
    """ETS CSV format 3/1: četiri kolone Main;Middle;Sub;Address, sve pod navodnicima."""
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f, delimiter=";", quoting=csv.QUOTE_ALL, lineterminator="\r\n")
        w.writerow(["Main", "Middle", "Sub", "Address"])
        for m in sorted({g.main for g in gas}):
            w.writerow([MAIN_GROUPS[m], "", "", f"{m}/-/-"])
            for mid in sorted({g.middle for g in gas if g.main == m}):
                w.writerow(["", MIDDLE_GROUPS[(m, mid)][0], "", f"{m}/{mid}/-"])
                for g in gas:
                    if g.main == m and g.middle == mid:
                        w.writerow(["", "", g.name, g.address])


def write_markdown(gas: list[GroupAddress], path: Path, title: str) -> None:
    lines = [f"# Grupne adrese - {title}", "",
             f"Ukupno adresa: {len(gas)}", ""]
    for m in sorted({g.main for g in gas}):
        lines += [f"## {m} {MAIN_GROUPS[m]}", ""]
        for mid in sorted({g.middle for g in gas if g.main == m}):
            lines += [f"### {m}/{mid} {MIDDLE_GROUPS[(m, mid)][0]}", "",
                      "| Adresa | Naziv | DPT | Opis |", "|---|---|---|---|"]
            for g in gas:
                if g.main == m and g.middle == mid:
                    lines.append(f"| {g.address} | {g.name} | {g.dpt or ''} | {g.description} |")
            lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")


# --------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Generator KNX grupnih adresa iz plan.toml")
    ap.add_argument("plan", type=Path, help="putanja do plan.toml")
    ap.add_argument("--out", type=Path, help="izlazni folder (podrazumevano iz plana)")
    ap.add_argument("--check", action="store_true", help="samo validiraj plan, ne piši fajlove")
    args = ap.parse_args(argv)

    plan = load_plan(args.plan)
    gas = generate(plan)
    title = plan.get("projekat", {}).get("naziv", "KNX")

    if args.check:
        print(f"Plan je ispravan: {len(plan['prostorije'])} prostorija, {len(gas)} grupnih adresa")
        return 0

    out_dir = args.out or (args.plan.parent / plan.get("projekat", {}).get("izlaz", "out"))
    out_dir.mkdir(parents=True, exist_ok=True)
    write_xml(gas, out_dir / "grupne_adrese.xml")
    write_csv(gas, out_dir / "grupne_adrese.csv")
    write_markdown(gas, out_dir / "grupne_adrese.md", title)
    print(f"Generisano {len(gas)} grupnih adresa u {out_dir}/")
    print("  grupne_adrese.xml  -> ETS: Group Addresses > Import (sa DPT tipovima)")
    print("  grupne_adrese.csv  -> ETS: Group Addresses > Import (CSV 3/1, bez DPT)")
    print("  grupne_adrese.md   -> dokumentacija")
    return 0


if __name__ == "__main__":
    sys.exit(main())
