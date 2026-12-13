"""The versioned OSM snapshot is the shared source for road lengths and tracks."""

import bisect
import json
import math
from functools import lru_cache
from pathlib import Path

ATLAS_FILE = Path(__file__).parent / "data" / "roads.json"
ATLAS = json.loads(ATLAS_FILE.read_text())
PLACES = ATLAS["places"]
ROADS = ATLAS["roads"]
# Border processing and toll classifications are assumptions of the demo.
CHARGES = {
    "Lviv|Warsaw": (3, 30),
    "Berlin|Warsaw": (0, 15),
    "Berlin|Prague": (0, 12),
    "Lviv|Prague": (3, 30),
    "Prague|Warsaw": (0, 15),
    "Krakow|Lviv": (2.5, 25),
    "Krakow|Prague": (0, 10),
    "Krakow|Warsaw": (0, 8),
    "Chisinau|Vinnytsia": (2, 18),
    "Chisinau|Odesa": (2, 18),
    "Bucharest|Chisinau": (2, 20),
    "Bucharest|Budapest": (0, 20),
    "Budapest|Prague": (0, 18),
    "Budapest|Lviv": (3, 25),
    "Chernivtsi|Chisinau": (2, 18),
}
# Illustrative incident locations and minutes, never live traffic reports.
CONDITIONS = {
    "Kyiv|Lviv": ("roadworks", 22),
    "Mykolaiv|Odesa": ("congestion", 18),
    "Kyiv|Zhytomyr": ("congestion", 25),
    "Kyiv|Poltava": ("roadworks", 35),
    "Lviv|Vinnytsia": ("rain", 20),
    "Lviv|Ternopil": ("roadworks", 18),
    "Stryzhavka|VinnytsiaStation": ("congestion", 9),
    "Vinnytsia|Yakushyntsi": ("congestion", 12),
    "Lityn|Yakushyntsi": ("roadworks", 15),
    "Dnipro|Uman": ("rain", 30),
    "Lviv|Warsaw": ("congestion", 20),
}
TRAFFIC_LEVELS = {"clear": 0, "typical": 1, "busy": 2}


def road_key(a, b):
    return "|".join(sorted((a, b)))


def charges(a, b):
    return CHARGES.get(road_key(a, b), (0, 0))


@lru_cache(maxsize=1024)
def condition(a, b, level="typical"):
    kind, minutes = CONDITIONS.get(road_key(a, b), ("clear", 0))
    minutes *= TRAFFIC_LEVELS[level]
    return (kind if minutes else "clear"), minutes


@lru_cache(maxsize=256)
def drive_hours(a, b):
    road = ROADS[a + "|" + b]
    return max(road["km"] / 65, road["minutes"] / 60)


@lru_cache(maxsize=256)
def cumulative(a, b):
    points = ROADS[a + "|" + b]["geometry"]
    out = [0.0]
    for (lat, lon), (lat2, lon2) in zip(points, points[1:]):
        dx = (lon2 - lon) * math.cos(math.radians((lat + lat2) / 2))
        out.append(out[-1] + math.hypot(lat2 - lat, dx))
    return out


def location(a, b, progress):
    points = ROADS[a + "|" + b]["geometry"]
    lengths = cumulative(a, b)
    distance = min(1, max(0, progress)) * lengths[-1]
    idx = min(len(points) - 2, max(0, bisect.bisect_right(lengths, distance) - 1))
    fraction = (distance - lengths[idx]) / max(1e-12, lengths[idx + 1] - lengths[idx])
    lat, lon = points[idx]
    lat2, lon2 = points[idx + 1]
    return {"lat": lat + (lat2 - lat) * fraction, "lon": lon + (lon2 - lon) * fraction}
