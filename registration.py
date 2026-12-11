"""Validation for persistent driver and vehicle registrations."""

import math
import unicodedata
from uuid import uuid4

from engine import CITIES, SIMULATION_VEHICLES, VEHICLE_TOLL
from fleet import GOODS

TEMPLATES = {"van": "VAN", "truck": "TRUCK", "tractor": "SEMI", "car": "CAR", "minibus": "SHUTTLE"}


def text_field(value, label, limit=80):
    if (
        not isinstance(value, str)
        or not 1 <= len(value.strip()) <= limit
        or any(ord(c) < 32 for c in value)
    ):
        raise ValueError(f"Check the {label}")
    return " ".join(value.split())


def plate_key(value):
    aliases = str.maketrans("АВЕІКМНОРСТХ", "ABEIKMHOPCTX")
    return "".join(
        c for c in unicodedata.normalize("NFKC", value).upper().translate(aliases) if c.isalnum()
    )


def number(value, label, maximum=100_000, integer=False):
    if isinstance(value, bool) or (integer and not isinstance(value, int)):
        raise ValueError(f"Check the {label}")
    if not isinstance(value, (int, float)) or not math.isfinite(value) or not 0 <= value <= maximum:
        raise ValueError(f"Check the {label}")
    return value


def new_driver(data):
    uk = text_field(data.get("name"), "driver name")
    en = text_field(data.get("name_en") or uk, "driver name")
    return "D-" + uuid4().hex[:12].upper(), dict(uk=uk, en=en)


def new_vehicle(data):
    template = TEMPLATES.get(data.get("type"))
    spec = next((v for v in SIMULATION_VEHICLES if v["id"] == template), None)
    if not spec or data.get("base") not in CITIES:
        raise ValueError("Choose a vehicle type and base")
    model = text_field(data.get("name"), "vehicle model")
    plate = text_field(data.get("plate"), "number plate", 20).upper()
    if not 2 <= len(plate_key(plate)) <= 16:
        raise ValueError("Check the number plate")
    kg = number(data.get("kg", spec["kg"]), "payload")
    m3 = number(data.get("m3", spec["m3"]), "volume", 1000)
    seats = number(data.get("seats", 0), "passenger seats", 64, True)
    lift = number(data.get("tail_lift_kg", 0), "tail lift capacity")
    jack = data.get("pallet_jack", False)
    goods = data.get("goods", ["general"])
    if not isinstance(goods, list) or any(g not in GOODS for g in goods) or not goods:
        raise ValueError("Choose supported goods")
    if any(g != "passengers" for g in goods) and (not kg or not m3):
        raise ValueError("Cargo weight and volume must be greater than zero")
    if "passengers" in goods and not seats:
        raise ValueError("Passenger transfers require seats")
    if type(jack) is not bool:
        raise ValueError("Check the pallet truck option")
    return dict(
        id="V-" + uuid4().hex[:12].upper(),
        name=model,
        plate=plate,
        base=data["base"],
        kg=kg,
        m3=m3,
        seats=seats,
        max_seats=seats,
        goods=list(dict.fromkeys(goods)),
        supported_goods=list(dict.fromkeys(goods)),
        tail_lift_kg=lift,
        pallet_jack=jack,
        vehicle_type=data["type"],
        driver=None,
        automatic=False,
        toll_rate=VEHICLE_TOLL[template],
        **{k: spec[k] for k in ("empty", "loaded", "tank", "fuel", "wear")},
    )
