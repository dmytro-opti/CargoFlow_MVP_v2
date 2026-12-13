"""Small, deterministic logistics simulator with bounded route search.

Distances and road times come from the bundled OSM snapshot. Fees and traffic are simulated.
Internal time is decimal hours. Human-readable time is formatted at the edges.
"""

import heapq
import math
import re
from functools import lru_cache

from currencies import to_eur

from fleet import FLEET, EXTRA_MODELS, EXTRA_TOLLS, fits, load_fraction
from geography import PLACES as CITIES, ROADS, charges, condition, drive_hours

# The public LINKS list describes each corridor once. Routing uses directed OSM distances.
G = {city: [] for city in CITIES}
LINKS = []
for key, road in ROADS.items():
    a, b = key.split("|")
    border, fee = charges(a, b)
    G[a].append((b, road["km"], border, fee))
    if a < b:
        LINKS.append((a, b, road["km"], border, fee))

VEHICLES = [
    dict(
        id="VAN",
        name="Mercedes-Benz Sprinter 314",
        plate="AA 3140 CF",
        base="Kyiv",
        kg=1200,
        m3=12,
        tank=80,
        fuel=55,
        empty=9,
        loaded=12,
        wear=0.12,
    ),
    dict(
        id="TRUCK",
        name="MAN TGL",
        plate="BC 2085 CF",
        base="Lviv",
        kg=8000,
        m3=40,
        tank=250,
        fuel=150,
        empty=18,
        loaded=24,
        wear=0.22,
    ),
    dict(
        id="SEMI",
        name="Volvo FH",
        plate="AE 7210 CF",
        base="Kyiv",
        kg=22000,
        m3=90,
        tank=600,
        fuel=350,
        empty=25,
        loaded=32,
        wear=0.35,
    ),
    dict(
        id="CAR",
        name="Škoda Octavia Combi",
        plate="AB 1024 CF",
        base="Kyiv",
        kg=300,
        m3=1.5,
        tank=55,
        fuel=40,
        empty=6,
        loaded=8,
        wear=0.09,
        skills=["electric"],
    ),
]
for vehicle in VEHICLES:
    vehicle.update(FLEET[vehicle["id"]])

SIMULATION_VEHICLES = (*VEHICLES, *EXTRA_MODELS)

VEHICLE_TOLL = {"CAR": 0.5, "VAN": 0.75, "TRUCK": 1, "SEMI": 1.5, **EXTRA_TOLLS}
RAW = [
    "A1 | Kyiv -> Lviv | 850 EUR | 800 kg | 8 m3 | 0-30 h | due 40 h",
    "A2 | Lviv -> Warsaw | 1150 EUR | 1000 kg | 10 m3 | 0-55 h | due 75 h",
    "A3 | Warsaw -> Kyiv | 1950 EUR | 900 kg | 9 m3 | 0-100 h | due 140 h",
    "A4 | Lviv -> Berlin | 2600 EUR | 6500 kg | 32 m3 | 0-48 h | due 80 h",
    "A5 | Berlin -> Prague | 1300 EUR | 7000 kg | 34 m3 | 0-95 h | due 120 h",
    "A6 | Prague -> Lviv | 2200 EUR | 5500 kg | 30 m3 | 0-130 h | due 175 h",
    "A7 | Warsaw -> Berlin | 3200 EUR | 18000 kg | 75 m3 | 0-30 h | due 55 h",
    "A8 | Berlin -> Warsaw | 2700 EUR | 17000 kg | 70 m3 | 0-90 h | due 120 h",
    "A9 | Warsaw -> Prague | 3100 EUR | 20000 kg | 80 m3 | 0-120 h | due 155 h",
    "A10 | Odesa -> Kyiv | 800 EUR | 600 kg | 6 m3 | 0-30 h | due 40 h",
    "A11 | Warsaw -> Kyiv | 2700 EUR | 19000 kg | 78 m3 | 0-145 h | due 195 h",
    "S1 | Kyiv -> Lviv | 950 EUR | 0 kg | 0 m3 | 0-30 h | due 40 h | service electric 2 h",
    "S2 | Lviv -> Odesa | 1400 EUR | 0 kg | 0 m3 | 0-70 h | due 100 h | service electric 3 h",
    "S3 | Odesa -> Kyiv | 1050 EUR | 0 kg | 0 m3 | 0-120 h | due 150 h | service electric 1 h",
]
PAT = (
    r"\s*([\w-]+)\s*\|\s*(\w+)\s*->\s*(\w+)\s*\|\s*(\d+(?:\.\d+)?)\s+(EUR|PLN|MDL|UAH|USD)"
    r"\s*\|\s*(\d+(?:\.\d+)?) kg\s*\|\s*(\d+(?:\.\d+)?) m3\s*\|\s*"
    r"(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?) h\s*\|\s*due (\d+(?:\.\d+)?) h\s*"
)


def duration(hours):
    minutes = max(0, round(hours * 60))
    return f"{minutes // 60} h {minutes % 60:02d} min"


def validate_order(order):
    o = dict(order)
    o.setdefault("kind", "cargo")
    if o["kind"] not in ("cargo", "service", "passenger"):
        raise ValueError("Unknown transport type")
    seats = o.get("passengers", 0)
    if isinstance(seats, bool) or not isinstance(seats, int) or not 0 <= seats <= 64:
        raise ValueError("Passenger count must be a whole number from 0 to 64")
    o["passengers"] = seats
    o.setdefault("goods", "passengers" if o["kind"] == "passenger" else "general")
    if o["kind"] != "passenger" and (
        seats or o["goods"] not in ("general", "glass", "electronics")
    ):
        raise ValueError("Choose a supported cargo type")
    if o.get("a") not in G or o.get("b") not in G or o["a"] == o["b"]:
        raise ValueError("Choose two different cities from the road network")
    o["id"] = str(o.get("id", ""))
    if not re.fullmatch(r"[\w-]{1,48}", o["id"]):
        raise ValueError("Order ID must contain 1–48 letters, digits, underscores or hyphens")
    for key in ("revenue", "kg", "m3", "early", "late", "due", "service_hours"):
        o[key] = float(o.get(key, 0))
        if not math.isfinite(o[key]) or o[key] < 0:
            raise ValueError(f"{key} must be a finite nonnegative number")
    if o["revenue"] <= 0 or not o["early"] <= o["late"] <= o["due"] or o["due"] > 10000:
        raise ValueError("Check the price and pickup/delivery time windows")
    if o.get("kind", "cargo") == "service":
        if o["kg"] or o["m3"] or o["service_hours"] <= 0 or not o.get("skill"):
            raise ValueError("Service orders need a skill and positive service time, with no cargo")
    elif o["kind"] == "passenger":
        if not seats or o["kg"] or o["m3"] or o["goods"] != "passengers":
            raise ValueError("Passenger transfers require seats and zero freight weight and volume")
    elif min(o["kg"], o["m3"]) <= 0:
        raise ValueError("Cargo weight and volume must be greater than zero")
    lift = o.get("lift_load_kg", 0)
    if (
        isinstance(lift, bool)
        or not isinstance(lift, (int, float))
        or not math.isfinite(lift)
        or not 0 <= lift <= o["kg"]
    ):
        raise ValueError("The heaviest lifted item must fit within the cargo weight")
    jack = o.get("needs_pallet_jack", False)
    if type(jack) is not bool or (o["kind"] != "cargo" and (lift or jack)):
        raise ValueError("Handling equipment applies to cargo orders")
    o.update(lift_load_kg=lift, needs_pallet_jack=jack)
    o.setdefault("skill", None)
    o.setdefault("currency", "EUR")
    o.setdefault("amount", o["revenue"])
    return o


def parse(text, rates=None):
    text = text.strip()
    service = re.search(r"\s*\| service (\w+) (\d+(?:\.\d+)?) h$", text)
    if service:
        text = text[: service.start()]
    match = re.fullmatch(PAT, text, re.IGNORECASE)
    if not match:
        raise ValueError("Use: ID | Kyiv -> Lviv | 850 EUR | 800 kg | 8 m3 | 0-30 h | due 40 h")
    order_id, a, b, amount, currency, kg, m3, early, late, due = match.groups()
    return validate_order(
        dict(
            id=order_id,
            a=a,
            b=b,
            revenue=to_eur(amount, currency, rates),
            amount=float(amount),
            currency=currency.upper(),
            kg=kg,
            m3=m3,
            early=early,
            late=late,
            due=due,
            kind="service" if service else "cargo",
            skill=service[1] if service else None,
            service_hours=float(service[2]) if service else 0,
        )
    )


@lru_cache(maxsize=1024)
def shortest_distance(origin, destination):
    queue = [(0, origin, ())]
    visited = set()
    while queue:
        km, city, segments = heapq.heappop(queue)
        if city == destination:
            return km, segments
        if city in visited:
            continue
        visited.add(city)
        for dest, d, *_ in G[city]:
            if dest not in visited:
                heapq.heappush(queue, (km + d, dest, segments + ((city, dest),)))
    raise ValueError("No road connects these stops")


@lru_cache(maxsize=4096)
def path(a, b, toll_factor=1, km_cost=1, border_factor=1, traffic="typical"):
    queue, seen = [(0, a, ())], set()
    while queue:
        cost, city, edges = heapq.heappop(queue)
        if city in seen:
            continue
        seen.add(city)
        if city == b:
            return edges
        for dest, km, border, fee in G[city]:
            if dest not in seen:
                _, minutes = condition(city, dest, traffic)
                time_adjustment = drive_hours(city, dest) - km / 65 + minutes / 60
                estimate = (
                    km * km_cost
                    + (km * 0.035 if fee else 0) * toll_factor
                    + fee
                    + (border * border_factor + time_adjustment) * 12
                )
                heapq.heappush(
                    queue, (cost + estimate, dest, edges + ((city, dest, km, border, fee),))
                )
    raise ValueError("No road connection")


def evaluate(
    v, seq, price=1.6, return_base=True, toll_factor=1, border_factor=1, traffic="typical"
):
    t = drive = shift = continuous = km = empty = liters = fees = rest = border = tolls = 0.0
    useful = cargo_km = weighted = last_return = traffic_hours = 0.0
    fuel, loc, events = v["fuel"], v["base"], []

    def sleep():
        nonlocal t, drive, shift, rest, continuous
        start = t
        t += 11
        rest += 11
        drive = shift = continuous = 0
        events.append(dict(type="sleep", start=start, end=t))

    def work(hours):
        nonlocal t, shift
        while hours > 1e-8:
            if shift >= 13 - 1e-8:
                sleep()
            step = min(hours, 13 - shift)
            t += step
            shift += step
            hours -= step

    def travel(dest, load=None):
        nonlocal \
            t, \
            drive, \
            shift, \
            continuous, \
            km, \
            empty, \
            liters, \
            fees, \
            rest, \
            border, \
            fuel, \
            loc, \
            tolls, \
            useful, \
            cargo_km, \
            weighted, \
            traffic_hours
        factor = toll_factor * v.get("toll_rate", VEHICLE_TOLL.get(v["id"], 1))
        roads = path(
            loc,
            dest,
            factor,
            v["wear"] + v["empty"] * price / 100 + 12 / 65,
            border_factor,
            traffic,
        )
        for a, b, distance, wait, fee in roads:
            wait *= border_factor
            toll = (distance * 0.035 if fee else 0) * factor
            ratio = load_fraction(v, load)
            rate = v["empty"] + (v["loaded"] - v["empty"]) * ratio
            need = distance * rate / 100
            if need > v["tank"] + 1e-8:
                raise ValueError("Tank capacity exceeded between fuel stops")
            if need > fuel:
                start = t
                work(0.25)
                fuel = v["tank"]
                events.append(dict(type="refuel", at=a, start=start, end=t))
            start = t
            incident, delay = condition(a, b, traffic)
            if delay:
                work(delay / 60)
                traffic_hours += delay / 60
                events.append(dict(type="incident", kind=incident, at=a, start=start, end=t))
            remain = drive_hours(a, b)
            speed = distance / remain
            # Movement segments preserve stops: tracking never moves during rest or a border wait.
            movements = []
            covered = 0
            while remain > 1e-8:
                if drive >= 9 - 1e-8 or shift >= 13 - 1e-8:
                    sleep()
                if continuous >= 4.5 - 1e-8:
                    if shift + 0.75 > 13:
                        sleep()
                    else:
                        events.append(dict(type="break", start=t, end=t + 0.75))
                        t += 0.75
                        shift += 0.75
                        rest += 0.75
                    continuous = 0
                step = min(remain, 9 - drive, 13 - shift, 4.5 - continuous)
                movements.append(
                    dict(
                        start=t,
                        end=t + step,
                        p0=covered / distance,
                        p1=(covered + step * speed) / distance,
                    )
                )
                t += step
                drive += step
                shift += step
                continuous += step
                remain -= step
                covered += step * speed
            km += distance
            empty += distance if load is None else 0
            useful += distance if load is not None else 0
            if load and load["kind"] == "cargo":
                cargo_km += distance
                weighted += distance * ratio
            liters += need
            fuel -= need
            fees += fee
            tolls += toll
            border += wait
            work(wait)
            events.append(
                dict(
                    type="empty" if load is None else load["kind"],
                    **{"from": a, "to": b},
                    km=distance,
                    start=start,
                    end=t,
                    movements=movements,
                    order_id=load["id"] if load else None,
                    toll=round(toll, 2),
                    border_fee=fee,
                    cost=round(
                        need * price + distance * v["wear"] + toll + fee + (t - start) * 12, 2
                    ),
                )
            )
        loc = dest

    try:
        for order in seq:
            if not fits(v, order):
                return None
            events.append(dict(type="assignment", for_order=order["id"], end=t))
            travel(order["a"])
            # Waiting is elapsed time, not extra work hours inflated by daily rest.
            if t < order["early"]:
                wait = order["early"] - t
                events.append(dict(type="wait", at=loc, start=t, end=order["early"]))
                t = order["early"]
                if wait >= 11:
                    drive = shift = continuous = 0
                    rest += wait
                else:
                    shift += wait
            if t > order["late"]:
                return None
            events.append(dict(type="pickup", for_order=order["id"], at=loc, end=t))
            work(0.5)
            travel(order["b"], order)
            work(0.5 + order["service_hours"])
            if t > order["due"]:
                return None
            events.append(dict(type="delivered", id=order["id"], end=t))
        if return_base:
            before = empty
            travel(v["base"])
            last_return = empty - before
    except ValueError:
        return None
    revenue = sum(o["revenue"] for o in seq)
    costs = dict(
        fuel=liters * price,
        driver=t * 12,
        border_fees=fees,
        tolls=tolls,
        wear=km * v["wear"],
        handling=len(seq) * 20,
    )
    return dict(
        orders=[o["id"] for o in seq],
        route=[v["base"]]
        + [o["a"] + " → " + o["b"] for o in seq]
        + ([v["base"]] if return_base else []),
        profit=round(revenue - sum(costs.values()), 2),
        revenue=round(revenue, 2),
        costs={k: round(x, 2) for k, x in costs.items()},
        km=km,
        empty_km=empty,
        hours=round(t, 6),
        duration=duration(t),
        rest_hours=round(rest, 6),
        rest_duration=duration(rest),
        border_hours=border,
        traffic_hours=traffic_hours,
        liters=round(liters, 2),
        profit_per_hour=round((revenue - sum(costs.values())) / max(t, 0.01), 2),
        events=events,
        return_empty_km=last_return,
        useful_pct=round(100 * useful / max(km, 1), 1),
        cargo_load_pct=round(100 * weighted / max(cargo_km, 1), 1),
        paid_return=bool(seq and seq[-1]["b"] == v["base"]),
        backhaul_km=sum(e["km"] for e in events if e.get("order_id") and e.get("to") == v["base"]),
    )


def route_rank(plan):
    return -plan["profit"], plan["empty_km"], plan["hours"], plan["orders"]


def optimize(
    raw=RAW,
    price=1.6,
    return_base=True,
    toll_factor=1,
    border_factor=1,
    min_useful=0,
    require_backhaul=False,
    vehicle_ids=None,
    vehicles=None,
    traffic="typical",
):
    orders = [parse(s) if isinstance(s, str) else validate_order(s) for s in raw if s]
    if len(orders) > 250 or len({o["id"] for o in orders}) != len(orders):
        raise ValueError("Maximum 250 unique orders per scenario")
    if not math.isfinite(price) or price <= 0 or price > 100:
        raise ValueError("Fuel price must be greater than 0 and at most 100 EUR/l")
    if not all(
        math.isfinite(x) and 0 <= x <= 100 for x in (toll_factor, border_factor, min_useful)
    ):
        raise ValueError("Scenario values must be between 0 and 100")
    result = {}
    for vehicle in VEHICLES if vehicles is None else vehicles:
        if vehicle_ids and vehicle["id"] not in vehicle_ids:
            continue
        candidates = [o for o in orders if fits(vehicle, o)]
        routes = []
        feasible = 0
        best_by_length = {}
        exact = len(candidates) <= 16
        nearby = {}
        frontier = [()]
        for depth in (1, 2, 3):
            partials = []
            for seq in frontier:
                used = {o["id"] for o in seq}
                options = candidates
                bounded = bool(seq) and len(candidates) > 32
                if bounded:
                    drop = seq[-1]["b"]
                    if drop not in nearby:
                        nearby[drop] = sorted(
                            candidates,
                            key=lambda o: (
                                shortest_distance(drop, o["a"])[0],
                                -o["revenue"],
                                o["id"],
                            ),
                        )
                    options = nearby[drop]
                extensions = 0
                for order in options:
                    if order["id"] in used:
                        continue
                    next_seq = seq + (order,)
                    partial = evaluate(
                        vehicle,
                        next_seq,
                        price,
                        False,
                        toll_factor,
                        border_factor,
                        traffic,
                    )
                    if partial is None:
                        continue
                    if depth < 3:
                        partials.append((partial["profit"], next_seq))
                    if depth >= 2:
                        route = (
                            evaluate(
                                vehicle,
                                next_seq,
                                price,
                                return_base,
                                toll_factor,
                                border_factor,
                                traffic,
                            )
                            if return_base
                            else partial
                        )
                        if (
                            route
                            and route["useful_pct"] >= min_useful
                            and (not require_backhaul or route["paid_return"])
                        ):
                            feasible += 1
                            if depth not in best_by_length or route_rank(route) < route_rank(
                                best_by_length[depth]
                            ):
                                best_by_length[depth] = route
                            # Each route has a detailed timeline. Retain only the five shown to callers.
                            if len(routes) < 5 or route_rank(route) < route_rank(routes[-1]):
                                routes.append(route)
                                routes.sort(key=route_rank)
                                del routes[5:]
                    extensions += 1
                    if bounded and extensions == 8:
                        break
            partials.sort(key=lambda p: -p[0])
            frontier = [p[1] for p in (partials if exact else partials[:32])]
        baseline = (
            evaluate(
                vehicle,
                [next(o for o in orders if o["id"] == routes[0]["orders"][0])],
                price,
                return_base,
                toll_factor,
                border_factor,
                traffic,
            )
            if routes
            else None
        )
        result[vehicle["id"]] = dict(
            vehicle=vehicle,
            feasible=feasible,
            routes=routes,
            best2=best_by_length.get(2),
            best3=best_by_length.get(3),
            baseline=baseline,
            search="exhaustive" if exact else "beam (width 32)",
        )
    return result


def network(
    vehicle_id="VAN", price=1.6, toll_factor=1, border_factor=1, traffic="typical", vehicle=None
):
    vehicle = vehicle or next(v for v in SIMULATION_VEHICLES if v["id"] == vehicle_id)

    def estimate(a, b):
        road = ROADS[a + "|" + b]
        km = road["km"]
        wait, fee = charges(a, b)
        fuel = km * vehicle["empty"] / 100 * price
        toll = (
            (km * 0.035 if fee else 0)
            * toll_factor
            * vehicle.get("toll_rate", VEHICLE_TOLL.get(vehicle_id, 1))
        )
        incident, delay = condition(a, b, traffic)
        hours = drive_hours(a, b)
        driver = (hours + wait * border_factor + delay / 60) * 12
        wear = km * vehicle["wear"]
        return dict(
            a=a,
            b=b,
            km=km,
            refs=road["refs"],
            streets=road["streets"],
            drive_hours=hours,
            osrm_minutes=road["minutes"],
            incident=incident,
            delay_minutes=delay,
            border_hours=wait * border_factor,
            fee=fee,
            toll=round(toll, 2),
            fuel=round(fuel, 2),
            wear=round(wear, 2),
            driver=round(driver, 2),
            cost=round(fuel + toll + fee + driver + wear, 2),
        )

    directions = {k: estimate(*k.split("|")) for k in ROADS}
    return dict(
        cities=CITIES, edges=[directions[a + "|" + b] for a, b, *_ in LINKS], directions=directions
    )
