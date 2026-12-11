"""Build the offline Vinnytsia demonstration map from an OSM France regional PBF.

Only this optional build tool needs the osmium Python package. Input is a published
regional download. The application serves the resulting JSON without dependencies.
"""

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

import osmium
from refresh_atlas import simplify

BOUNDS = (49.17, 28.025, 49.389, 28.578)
SOURCE = "https://download.openstreetmap.fr/extracts/europe/ukraine/vinnytsia_oblast-latest.osm.pbf"
OUTPUT = Path(__file__).resolve().parents[1] / "static/assets/vinnytsia-map.json"


def inside(lat, lon):
    return BOUNDS[0] <= lat <= BOUNDS[2] and BOUNDS[1] <= lon <= BOUNDS[3]


def feature_type(tags):
    if tags.get("natural") == "water" or tags.get("waterway") == "riverbank":
        return "water"
    if (
        tags.get("landuse") in ("forest", "recreation_ground")
        or tags.get("leisure") == "park"
        or tags.get("natural") == "wood"
    ):
        return "green"
    if tags.get("waterway") in ("river", "stream", "canal"):
        return "river"
    if tags.get("railway") == "rail" and not tags.get("service"):
        return "rail"
    highway = tags.get("highway", "").removesuffix("_link")
    if highway in ("trunk", "motorway", "primary"):
        return "main"
    if highway in ("secondary", "tertiary"):
        return "road"
    if highway in ("residential", "unclassified", "living_street"):
        return "street"
    return None


class LocalMap(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.shapes = {}
        self.places = []
        self.street_names = {}

    def node(self, node):
        if not inside(node.location.lat, node.location.lon):
            return
        rank = {"city": 1, "town": 2, "village": 3, "hamlet": 4, "suburb": 5}.get(
            node.tags.get("place")
        )
        name = node.tags.get("name:uk") or node.tags.get("name")
        if rank and name:
            self.places.append(
                [
                    rank,
                    round(node.location.lat, 5),
                    round(node.location.lon, 5),
                    name,
                    node.tags.get("name:en", ""),
                ]
            )

    def way(self, way):
        kind = feature_type(way.tags)
        if not kind or not way.nodes:
            return
        points = [(p.lon, p.lat) for p in way.nodes if p.location.valid()]
        if len(points) < 2 or not any(inside(lat, lon) for lon, lat in points):
            return
        if kind in ("water", "green") and (len(points) < 4 or points[0] != points[-1]):
            return
        shape = simplify(points, 7 if kind != "street" else 4)
        if kind in ("green", "water") and len(shape) < 4:
            return
        self.shapes.setdefault(kind, []).append(shape)
        name = way.tags.get("name:uk") or way.tags.get("name")
        if kind in ("main", "road", "river") and name:
            mid = shape[len(shape) // 2]
            if inside(*mid) and (
                name not in self.street_names or len(shape) > self.street_names[name][0]
            ):
                self.street_names[name] = (len(shape), [6, *mid, name, way.tags.get("name:en", "")])

    def write(self, source, output):
        self.apply_file(str(source), locations=True, idx="flex_mem")
        data = dict(
            source=SOURCE,
            license="ODbL 1.0",
            retrieved=datetime.now(timezone.utc).date().isoformat(),
            bounds=BOUNDS,
            shapes=self.shapes,
            labels=sorted(self.places + [x[1] for x in self.street_names.values()]),
        )
        output.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(
            {kind: len(items) for kind, items in self.shapes.items()}, len(data["labels"]), "labels"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf", type=Path)
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    LocalMap().write(args.pbf, args.output)
