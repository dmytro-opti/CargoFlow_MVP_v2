"""Rebuild the OSM road snapshot. Run manually, never at application startup.

The public routing and geocoding services are queried sequentially, at most once
per second. A round trip returns both directions with their own road geometry.
"""

import argparse
import json
import math
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
config = json.loads((ROOT / "data/hubs.json").read_text())
CITIES, LINKS = config["cities"], config["pairs"]

PLACES = {
    "VinnytsiaStation": (
        "Vinnytsia railway station, Ukraine",
        "Вінниця, залізничний вокзал",
        "Vinnytsia railway station",
        "station",
    ),
    "Stryzhavka": (
        "Стрижавка, Вінницька область, Україна",
        "Стрижавка",
        "Stryzhavka",
        "settlement",
    ),
    "Yakushyntsi": ("Якушинці, Вінницька область, Україна", "Якушинці", "Yakushyntsi", "village"),
    "Lityn": ("Літин, Вінницька область, Україна", "Літин", "Lityn", "settlement"),
}
EXTRA = [
    ("VinnytsiaStation", "Vinnytsia"),
    ("VinnytsiaStation", "Stryzhavka"),
    ("Vinnytsia", "Stryzhavka"),
    ("Vinnytsia", "Yakushyntsi"),
    ("Yakushyntsi", "Lityn"),
    ("Lityn", "Khmelnytskyi"),
    ("Stryzhavka", "Zhytomyr"),
]
UK_NAMES = {
    "Kyiv": "Київ",
    "Vinnytsia": "Вінниця",
    "Lviv": "Львів",
    "Odesa": "Одеса",
    "Dnipro": "Дніпро",
    "Kharkiv": "Харків",
    "Poltava": "Полтава",
    "Mykolaiv": "Миколаїв",
    "Uman": "Умань",
    "Zhytomyr": "Житомир",
    "Rivne": "Рівне",
    "Ternopil": "Тернопіль",
    "Khmelnytskyi": "Хмельницький",
    "Chernivtsi": "Чернівці",
    "Warsaw": "Варшава",
    "Berlin": "Берлін",
    "Prague": "Прага",
    "Krakow": "Краків",
    "Chisinau": "Кишинів",
    "Bucharest": "Бухарест",
    "Budapest": "Будапешт",
}


def fetch(url):
    time.sleep(1.05)
    raw = subprocess.check_output(
        [
            "curl",
            "-fLsS",
            "--max-time",
            "35",
            "--retry",
            "2",
            "--retry-delay",
            "2",
            "-A",
            "CargoFlow-Hackathon/4.0 (Ukraine logistics educational demo)",
            url,
        ]
    )
    return json.loads(raw)


def simplify(points, tolerance):
    """Douglas–Peucker; project to local metres before measuring deviation."""
    scale = 111320 * math.cos(math.radians(points[0][1]))
    planar = [(p[0] * scale, p[1] * 111320) for p in points]
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        i, j = stack.pop()
        x, y = planar[i]
        dx, dy = planar[j][0] - x, planar[j][1] - y
        length = dx * dx + dy * dy
        index = i
        largest = tolerance * tolerance
        for k in range(i + 1, j):
            px, py = planar[k]
            t = max(0, min(1, ((px - x) * dx + (py - y) * dy) / length)) if length else 0
            d = (px - x - t * dx) ** 2 + (py - y - t * dy) ** 2
            if d > largest:
                index, largest = k, d
        if index != i:
            keep.add(index)
            stack.extend([(i, index), (index, j)])
    return [[round(points[i][1], 5), round(points[i][0], 5)] for i in sorted(keep)]


def build(output):
    places = {
        k: dict(
            v,
            uk=UK_NAMES[k],
            en=k,
            category="city",
            url=f"https://www.openstreetmap.org/?mlat={v['lat']}&mlon={v['lon']}#map=15/{v['lat']}/{v['lon']}",
        )
        for k, v in CITIES.items()
        if k in UK_NAMES
    }
    for key, (query, uk, en, category) in PLACES.items():
        rows = fetch(
            "https://nominatim.openstreetmap.org/search?"
            + urlencode(
                {
                    "q": query,
                    "format": "jsonv2",
                    "limit": 1,
                    "countrycodes": "ua",
                    "accept-language": "uk",
                }
            )
        )
        if not rows:
            raise ValueError(f"No OSM place found for {key}")
        r = rows[0]
        places[key] = dict(
            lat=float(r["lat"]),
            lon=float(r["lon"]),
            country="UA",
            uk=uk,
            en=en,
            category=category,
            address=r["display_name"],
            url=f"https://www.openstreetmap.org/{r['osm_type']}/{r['osm_id']}",
        )
        print(key, r["lat"], r["lon"], places[key]["url"], flush=True)
    roads = {}
    pairs = list(dict.fromkeys([(r[0], r[1]) for r in LINKS] + EXTRA))
    dates = set()
    for a, b in pairs:
        points = ";".join(f"{places[k]['lon']:.6f},{places[k]['lat']:.6f}" for k in (a, b, a))
        url = f"https://router.project-osrm.org/route/v1/driving/{points}?overview=false&steps=true&geometries=geojson"
        d = fetch(url)
        if d.get("code") != "Ok":
            raise ValueError(f"{a} {b}: {d.get('code')}")
        if d.get("data_version"):
            dates.add(d["data_version"])
        for (start, end), leg in zip(((a, b), (b, a)), d["routes"][0]["legs"]):
            coords = []
            refs = {}
            names = {}
            for step in leg["steps"]:
                for p in step["geometry"]["coordinates"]:
                    if not coords or p != coords[-1]:
                        coords.append(p)
                for key, bag in [("ref", refs), ("name", names)]:
                    for token in step.get(key, "").split(";"):
                        if token.strip():
                            bag[token.strip()] = bag.get(token.strip(), 0) + step["distance"]
            roads[start + "|" + end] = dict(
                km=round(leg["distance"] / 1000, 3),
                minutes=round(leg["duration"] / 60, 2),
                refs=sorted(refs, key=refs.get, reverse=True)[:5],
                streets=sorted(names, key=names.get, reverse=True)[:4],
                geometry=simplify(coords, 12 if leg["distance"] < 35000 else 75),
            )
        print(f"{len(roads) // 2}/{len(pairs)} {a} — {b}", flush=True)
    result = dict(
        source="OpenStreetMap contributors / OSRM driving",
        license="ODbL 1.0",
        retrieved=datetime.now(timezone.utc).date().isoformat(),
        osm_versions=sorted(dates),
        places=places,
        roads=roads,
    )
    output.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=ROOT / "data" / "roads.json")
    build(parser.parse_args().output)
