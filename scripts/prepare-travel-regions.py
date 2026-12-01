"""Rebuild the travel atlas with a pinned mapshaper on PATH (see the map credits)."""

from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "public/data/travel/regions.topo.json"
NATURAL_EARTH = "https://naturalearth.s3.amazonaws.com/5.1.2"
GEOBOUNDARIES = (
    "https://www.geoboundaries.org/data/snapshots/"
    "acbe71aae678a129bd8d26547c17773d8c8e4c68609a4dec3b62be86ee5e7319/gbOpen"
)
SOURCES = {
    "countries": (f"{NATURAL_EARTH}/50m_cultural/ne_50m_admin_0_countries.zip",
                  "5fed433373581fa648920435f937d95f2d3c0200e067409c6478dcdf1b853139"),
    "regions": (f"{NATURAL_EARTH}/10m_cultural/ne_10m_admin_1_states_provinces.zip",
                "efc59726337323058f9446210adc96673179cd344e053666ee3d28cb58ba2b05"),
    "MAR": (f"{GEOBOUNDARIES}/MAR/ADM1/geoBoundaries-MAR-ADM1_simplified.geojson",
            "d42678e1cb44e773058c47cf9d840707f42ed57aff59ffbab5ff8d39c50088c7"),
    "CYP": (f"{GEOBOUNDARIES}/CYP/ADM1/geoBoundaries-CYP-ADM1_simplified.geojson",
            "3b4343d5d89ba49779e78c602291cc804dec2574232f94b2a375577eb9771d50"),
}

# Natural Earth's province/district shapes can be grouped into these first-level divisions.
UK_NATIONS = {"England": "ENG", "Scotland": "SCT", "Wales": "WLS", "Northern Ireland": "NIR"}
SPAIN_CODES = {"PM": "IB", "NA": "NC", "MU": "MC", "LO": "RI"}
HUNGARY_COUNTIES = {
    "SN": "GS", "SD": "CS", "ST": "NO", "SK": "JN", "ED": "PE", "EG": "HE",
    "MI": "BZ", "HV": "CS", "DU": "FE", "KM": "BK", "TB": "KE", "GY": "GS",
    "SH": "VA", "ZE": "ZA", "NK": "ZA", "VM": "VE", "KV": "SO", "PS": "BA",
    "SS": "TO", "SF": "FE", "BC": "BE", "DE": "HB", "NY": "SZ",
}

# Natural Earth 5.1.2 predates these ISO code changes.
CODE_UPDATES = {
    "CZ-PR": "CZ-10", "CZ-ST": "CZ-20", "CZ-JC": "CZ-31", "CZ-PL": "CZ-32",
    "CZ-KA": "CZ-41", "CZ-US": "CZ-42", "CZ-LI": "CZ-51", "CZ-KR": "CZ-52",
    "CZ-PA": "CZ-53", "CZ-VY": "CZ-63", "CZ-JM": "CZ-64", "CZ-OL": "CZ-71",
    "CZ-ZL": "CZ-72", "CZ-MO": "CZ-80",
    "PL-DS": "PL-02", "PL-KP": "PL-04", "PL-LU": "PL-06", "PL-LB": "PL-08",
    "PL-LD": "PL-10", "PL-MA": "PL-12", "PL-MZ": "PL-14", "PL-OP": "PL-16",
    "PL-PK": "PL-18", "PL-PD": "PL-20", "PL-PM": "PL-22", "PL-SL": "PL-24",
    "PL-SK": "PL-26", "PL-WN": "PL-28", "PL-WP": "PL-30", "PL-ZP": "PL-32",
    "FR-GUF": "FR-973", "FR-MTQ": "FR-972", "FR-GUA": "FR-971", "FR-LRE": "FR-974",
    "FR-MAY": "FR-976", "FR-COR": "FR-20R", "GR-A1": "GR-I",
    "ZA-NL": "ZA-KZN", "ZA-GT": "ZA-GP",
}
NAMES = {
    "AU-NSW": "New South Wales", "US-DC": "District of Columbia", "IE-D": "County Dublin",
    "IE-TA": "Tipperary", "ES-AN": "Andalusia", "ES-CT": "Catalonia", "ES-CN": "Canary Islands",
    "ES-IB": "Balearic Islands", "ES-NC": "Navarre", "ES-PV": "Basque Country",
    "IT-21": "Piedmont", "IT-23": "Aosta Valley", "IT-25": "Lombardy", "IT-52": "Tuscany",
    "IT-75": "Apulia", "IT-82": "Sicily", "IT-88": "Sardinia", "BG-22": "Sofia City",
    "MA-01": "Tanger-Tétouan-Al Hoceïma", "MA-03": "Fès-Meknès",
}
EXTRA_ALIASES = {"IT-75": ["Puglia"], "IT-82": ["Sicilia"], "IT-32": ["Südtirol", "South Tyrol"]}


def mapshaper(*args):
    subprocess.run(["mapshaper", *map(str, args)], check=True)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def fetch_sources(tmp):
    files = {}
    for key, (url, digest) in SOURCES.items():
        path = tmp / url.rsplit("/", 1)[1]
        subprocess.run(["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "3",
                        "--output", str(path), url], check=True)
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"{key} source changed: review the updated boundaries before regenerating")
        if path.suffix == ".zip":
            with ZipFile(path) as archive:
                for member in archive.namelist():
                    if Path(member).suffix in {".shp", ".shx", ".dbf", ".cpg", ".prj"}:
                        archive.extract(member, tmp)
            path = path.with_suffix(".shp")
        files[key] = path
    return files


def region_identity(row, ambiguous_codes, by_code):
    country, code = row["adm0_a3"], row["iso_3166_2"].strip()
    name = row["name_en"] or row["name"]
    aliases = [row["name"], row["name_it"], row["name_local"]]
    if country in {"ITA", "ESP", "FRA"}:
        # The 10m records are provinces/departments. Their names are not regional aliases.
        name = row["region"].strip()
        aliases = [name]
        code = row["region_cod"].strip()
        if country == "ESP":
            suffix = code.split(".")[1]
            code = "ES-" + SPAIN_CODES.get(suffix, suffix)
            if name == "Melilla":
                code = "ES-ML"
    elif country == "GBR":
        name = row["geonunit"]
        code, aliases = "GB-" + UK_NATIONS[name], [name]
    elif country == "HUN" and code[3:] in HUNGARY_COUNTIES:
        code = "HU-" + HUNGARY_COUNTIES[code[3:]]
        name = by_code[code]["name_en"]
        aliases = [by_code[code]["name"]]
    elif country != "IRL" and code != "AU-NSW" and code in ambiguous_codes:
        # Distinct places occasionally share an incorrect or obsolete ISO code in Natural Earth.
        code = row["adm1_code"]
    elif not re.fullmatch(r"[A-Z]{2}-[A-Z0-9]{1,3}", code):
        code = row["adm1_code"]
    code = CODE_UPDATES.get(code, code)
    name = NAMES.get(code, name)
    aliases += EXTRA_ALIASES.get(code, [])
    return code, name, [alias for alias in aliases if alias and alias != name]


def generate(tmp):
    files = fetch_sources(tmp)
    mapshaper(files["countries"], "-filter-fields", "ADM0_A3,ISO_N3_EH,NAME",
              "-o", "format=json", tmp / "countries.json")
    mapshaper(files["regions"], "-filter-fields",
              "adm1_code,adm0_a3,iso_3166_2,name,name_en,name_it,name_local,region,region_cod,geonunit",
              "-o", "format=json", tmp / "rows.json")
    countries = {c["ADM0_A3"]: c["ISO_N3_EH"] if c["ISO_N3_EH"] != "-99" else c["NAME"]
                 for c in read_json(tmp / "countries.json")}
    countries["IOA"] = "Indian Ocean Ter."  # Distinct record sharing Australia's numeric code.
    rows = read_json(tmp / "rows.json")
    counts = Counter(r["adm0_a3"] for r in rows)
    iso_counts = Counter(r["iso_3166_2"] for r in rows)
    ambiguous = {code for code, n in iso_counts.items() if n > 1}
    by_code = {r["iso_3166_2"]: r for r in rows}
    metadata, joins = {}, []
    for row in rows:
        country = row["adm0_a3"]
        # Single-feature layers in this snapshot repeat the whole country.
        if (country not in countries or country in {"MAR", "CYP", "CYN"}
                or counts[country] == 1 or not (row["name_en"] or row["name"])):
            continue
        key, name, aliases = region_identity(row, ambiguous, by_code)
        record = metadata.setdefault(key, {"country": countries[country], "name": name, "aliases": set()})
        record["aliases"].update(aliases)
        joins.append({"adm1_code": row["adm1_code"], "key": key})
    write_json(tmp / "joins.json", joins)
    mapshaper(files["regions"], "-join", tmp / "joins.json", "keys=adm1_code,adm1_code", "fields=key",
              "-filter", "!!key", "-dissolve", "key", "-o", tmp / "world.geojson")
    patches = []
    for country in ("MAR", "CYP"):
        for feature in read_json(files[country])["features"]:
            p = feature["properties"]
            key, name = p["shapeISO"], p["shapeName"]
            metadata[key] = {"country": countries[country], "name": NAMES.get(key, name), "aliases": {name}}
            feature["properties"] = {"key": key}
            patches.append(feature)
    write_json(tmp / "patches.geojson", {"type": "FeatureCollection", "features": patches})
    # Apply finer tolerances to small islands even when they belong to a large state.
    # Manhattan and Corfu disappear under a uniform global simplification threshold.
    mapshaper("-i", tmp / "world.geojson", tmp / "patches.geojson", "combine-files", "-merge-layers",
              "name=regions", "-explode", "-simplify", "variable", "keep-shapes",
              "percentage=this.area < 1e9 ? 0.30 : 0.08",
              "-dissolve", "key", "-o", "format=topojson",
              "quantization=360001", "id-field=key", tmp / "regions.json")
    topology = read_json(tmp / "regions.json")
    for geom in topology["objects"]["regions"]["geometries"]:
        entry = metadata[geom["id"]]
        props = {"country": entry["country"], "name": entry["name"]}
        aliases = sorted(entry["aliases"] - {entry["name"]})
        if aliases:
            props["aliases"] = aliases
        geom["properties"] = props
    OUT.parent.mkdir(parents=True, exist_ok=True)
    write_json(OUT, topology)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        generate(Path(directory))
