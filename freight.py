"""Synthetic freight market. Distances are loaded road kilometres in the bundled atlas."""

import random
from functools import lru_cache

from engine import (
    CITIES,
    SIMULATION_VEHICLES,
    evaluate,
    shortest_distance,
    validate_order,
)
from fleet import FLEET, load_fraction
from geography import ATLAS, TRAFFIC_LEVELS

MARKET_SIZE = 150
ORDINARY_LIMIT = 100
HEAVY_MIN_KG = 18000
HEAVY_MAX_KG = 20000
LONG_HAUL = (400, 1200)
GOODS_FACTORS = {"general": 1, "glass": 1.35, "electronics": 1.20}


def cargo_fare(km, kg, m3, goods="general"):
    handling = GOODS_FACTORS[goods]
    return 40 + handling * km * (0.68 + 0.00008 * kg + 0.006 * m3)


def passenger_fare(km, passengers):
    return 46 + km * (0.42 + 0.18 * passengers)


def distance_band(payload):
    if payload >= 12000:
        return LONG_HAUL
    if payload >= 3500:
        return (70, 650)
    if payload >= 1000:
        return (10, 550)
    return (3, 250)


@lru_cache(maxsize=256)
def lanes(band, origin=None, international=False):
    result = []
    for a in (origin,) if origin else CITIES:
        if not origin and CITIES[a]["country"] != "UA":
            continue
        for b in CITIES:
            if a == b or (CITIES[a]["country"] != CITIES[b]["country"]) != international:
                continue
            if band == LONG_HAUL and any(CITIES[k]["category"] != "city" for k in (a, b)):
                continue
            km = shortest_distance(a, b)[0]
            if band[0] <= km <= band[1]:
                result.append((a, b, km))
    return tuple(result)


def longhaul_order(ref, lane, rng):
    a, b, km = lane
    kg = rng.randrange(HEAVY_MIN_KG, HEAVY_MAX_KG + 1, 100)
    volume = rng.randint(64, 82)
    amount = round(cargo_fare(km, kg, volume), 2)
    return validate_order(
        dict(
            id=ref,
            a=a,
            b=b,
            kg=kg,
            m3=volume,
            goods="general",
            market="longhaul",
            loaded_km=km,
            amount=amount,
            currency="EUR",
            revenue=amount,
            early=0,
            late=96,
            due=192,
        )
    )


@lru_cache(maxsize=1)
def market_lanes():
    outbound = lanes(LONG_HAUL) + lanes(LONG_HAUL, international=True)
    result = {(a, b): km for a, b, km in outbound}
    for a, b, _ in outbound:
        reverse = shortest_distance(b, a)[0]
        if LONG_HAUL[0] <= reverse <= LONG_HAUL[1]:
            result[b, a] = reverse
    return tuple((a, b, km) for (a, b), km in sorted(result.items()))


@lru_cache(maxsize=1)
def opening_loads():
    rng = random.Random(7319)
    examples = [
        ("Kyiv", "Lviv"),
        ("Lviv", "Kyiv"),
        ("Dnipro", "Odesa"),
        ("Odesa", "Dnipro"),
    ]
    first = [(a, b, shortest_distance(a, b)[0]) for a, b in examples]
    remaining = [lane for lane in market_lanes() if lane[:2] not in examples]
    rng.shuffle(remaining)
    return tuple(
        longhaul_order(f"FTL-{i:03}", lane, rng)
        for i, lane in enumerate((first + remaining)[:MARKET_SIZE], 1)
    )


def fleet_group(v):
    if v["seats"] >= 8:
        return "passenger"
    if v["kg"] >= 12000:
        return "semi"
    if v["kg"] >= 3500:
        return "rigid"
    return "van" if v["kg"] >= 1000 else "courier"


@lru_cache(maxsize=1)
def demo_pairs():
    """Reference round trips for the original fleet, using the same fares as client quotes."""
    pairs = {}
    used_corridors = set()
    for spec in SIMULATION_VEHICLES:
        vid = spec["id"]
        v = spec | FLEET[vid]
        if vid in ("SEMI", "SCANIA"):
            start = 0 if vid == "SEMI" else 2
            pairs[vid] = opening_loads()[start : start + 2]
            continue
        base = v["base"]
        band = distance_band(v["kg"])
        if vid == "SHUTTLE":
            dest = "Stryzhavka"
        elif vid == "TRUCK":
            dest = "Krakow"
        else:
            dest = min(
                lanes(band, base),
                key=lambda lane: (
                    tuple(sorted((base, lane[1]))) in used_corridors,
                    abs(lane[2] - sum(band) / 2),
                ),
            )[1]
        used_corridors.add(tuple(sorted((base, dest))))
        group = fleet_group(v)
        seats = min(v["seats"], 10) if group == "passenger" else 0
        goods = "passengers" if seats else ("glass" if "glass" in v["goods"] else "electronics")
        kg, volume = round(v["kg"] * 0.45), round(v["m3"] * 0.4, 2)
        if seats:
            kg, volume = 0, 0
        elif vid == "CAR":
            kg, volume, goods = 10, 0.1, "general"
        orders = []
        for n, (a, b) in enumerate(((base, dest), (dest, base)), 1):
            km = shortest_distance(a, b)[0]
            fare = passenger_fare(km, seats) if seats else cargo_fare(km, kg, volume, goods)
            orders.append(
                validate_order(
                    dict(
                        id=f"TR-{vid}-{n}",
                        a=a,
                        b=b,
                        kind="passenger" if seats else "cargo",
                        goods=goods,
                        passengers=seats,
                        kg=kg,
                        m3=volume,
                        loaded_km=km,
                        amount=round(fare, 2),
                        currency="EUR",
                        revenue=round(fare, 2),
                        early=0,
                        late=140,
                        due=190,
                        offered_vehicle=vid,
                    )
                )
            )
        pairs[vid] = tuple(orders)
    return pairs


@lru_cache(maxsize=1)
def presentation_fleet():
    fleet = []
    for spec in SIMULATION_VEHICLES:
        v = spec | FLEET[spec["id"]]
        order = demo_pairs()[v["id"]][0]
        fleet.append(
            dict(
                id=v["id"],
                name=v["name"],
                group=fleet_group(v),
                origin=CITIES[order["a"]]["uk"],
                destination=CITIES[order["b"]]["uk"],
            )
        )
    return fleet


def presentation_case(vehicle_id, price, traffic):
    if vehicle_id not in demo_pairs() or traffic not in TRAFFIC_LEVELS or not 0.8 <= price <= 3.2:
        raise ValueError("Invalid presentation scenario")
    vehicle = next(v for v in SIMULATION_VEHICLES if v["id"] == vehicle_id) | FLEET[vehicle_id]
    orders = demo_pairs()[vehicle_id]

    def summary(sequence):
        route = evaluate(vehicle, sequence, price=price, traffic=traffic)
        keys = (
            "revenue",
            "costs",
            "profit",
            "km",
            "empty_km",
            "hours",
            "liters",
            "useful_pct",
        )
        return {key: route[key] for key in keys}

    sample = []
    for order in orders:
        sample.append(
            dict(
                id=order["id"],
                origin=CITIES[order["a"]]["uk"],
                destination=CITIES[order["b"]]["uk"],
                km=order["loaded_km"],
                kg=order["kg"],
                m3=order["m3"],
                fare=order["amount"],
                kind=order["kind"],
                factor=GOODS_FACTORS.get(order["goods"]),
                passengers=order["passengers"],
                fill=load_fraction(vehicle, order),
            )
        )
    return dict(
        vehicle=dict(
            name=vehicle["name"],
            kg=vehicle["kg"],
            m3=vehicle["m3"],
            wear=vehicle["wear"],
            empty=vehicle["empty"],
            loaded=vehicle["loaded"],
        ),
        loads=sample,
        empty=summary(orders[:1]),
        paired=summary(orders),
        market_size=len(opening_loads()),
        map_date=ATLAS["retrieved"],
        fleet=presentation_fleet(),
    )
