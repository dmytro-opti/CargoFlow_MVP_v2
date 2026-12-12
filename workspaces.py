"""Role-specific dispatch and customer workflows over the shared store."""

import json
import heapq
import time
from functools import lru_cache
from uuid import uuid4

from currencies import SUPPORTED, snapshot, to_eur
from engine import G, SIMULATION_VEHICLES, evaluate, optimize, route_rank, validate_order
from fleet import FLEET, apply_report, fits
from geography import ATLAS
from store import SUBMITTED, submitted_order

EXAMPLES = [
    dict(
        id="station",
        a="VinnytsiaStation",
        b="Stryzhavka",
        kind="passenger",
        goods="passengers",
        passengers=4,
        kg=0,
        m3=0,
    ),
    dict(
        id="glass",
        lift_load_kg=280,
        needs_pallet_jack=True,
        a="Yakushyntsi",
        b="Lityn",
        kind="cargo",
        goods="glass",
        passengers=0,
        kg=280,
        m3=3,
    ),
    dict(
        id="boards",
        a="Vinnytsia",
        b="Yakushyntsi",
        kind="cargo",
        goods="electronics",
        passengers=0,
        kg=120,
        m3=1.2,
    ),
    dict(
        id="krakow",
        a="Lviv",
        b="Krakow",
        kind="cargo",
        goods="electronics",
        passengers=0,
        kg=320,
        m3=2,
        currency="PLN",
    ),
]


def prepare_demo(store):
    """Add versioned fixtures once, without replacing existing orders, trips or payments."""
    with store.lock:
        if store.db.execute("SELECT 1 FROM demo_versions WHERE version='portals-16'").fetchone():
            return
        with store.db:
            demos = [
                (
                    "ST-104",
                    "VinnytsiaStation",
                    "Stryzhavka",
                    "passengers",
                    4,
                    0,
                    0,
                    3250,
                    "SHUTTLE",
                ),
                (
                    "ST-105",
                    "Stryzhavka",
                    "VinnytsiaStation",
                    "passengers",
                    3,
                    0,
                    0,
                    2850,
                    "SHUTTLE",
                ),
                ("ST-106", "Vinnytsia", "Yakushyntsi", "electronics", 0, 120, 1.2, 3600, "SHUTTLE"),
                ("ST-108", "Yakushyntsi", "Lityn", "passengers", 6, 0, 0, 4650, "SHUTTLE"),
                ("GL-207", "Yakushyntsi", "Lityn", "glass", 0, 280, 3, 5950, None),
                (
                    "EL-304",
                    "VinnytsiaStation",
                    "Stryzhavka",
                    "electronics",
                    0,
                    140,
                    1.6,
                    3900,
                    None,
                ),
            ]
            for i, a, b, goods, seats, kg, m3, amount, offered in demos:
                if store.db.execute("SELECT 1 FROM orders WHERE id=?", (i,)).fetchone():
                    continue
                o = dict(
                    id=i,
                    a=a,
                    b=b,
                    goods=goods,
                    passengers=seats,
                    kg=kg,
                    m3=m3,
                    amount=amount,
                    currency="UAH",
                    revenue=to_eur(amount, "UAH"),
                    kind="passenger" if seats else "cargo",
                    early=0,
                    late=96,
                    due=160,
                    offered_vehicle=offered,
                    lift_load_kg=280 if i == "GL-207" else 0,
                    needs_pallet_jack=i == "GL-207",
                )
                store._insert(o, "partners")
            used_corridors = set()
            for vehicle in SIMULATION_VEHICLES:
                vid = vehicle["id"]
                if vid == "SHUTTLE":
                    continue
                base = vehicle["base"]
                domestic = [
                    (dest, km)
                    for dest, km, *_ in G[base]
                    if ATLAS["places"][dest]["country"] == "UA"
                ]
                # The Lviv truck demonstrates a paid outbound and return leg on the Polish corridor.
                neighbor = (
                    "Krakow"
                    if vid == "TRUCK"
                    else min(
                        domestic,
                        key=lambda edge: (
                            tuple(sorted((base, edge[0]))) in used_corridors,
                            abs(edge[1] - 120),
                        ),
                    )[0]
                )
                used_corridors.add(tuple(sorted((base, neighbor))))
                for n, (a, b) in enumerate([(base, neighbor), (neighbor, base)], 1):
                    i = f"TR-{vid}-{n}"
                    if store.db.execute("SELECT 1 FROM orders WHERE id=?", (i,)).fetchone():
                        continue
                    cfg = FLEET[vid]
                    passengers = vid in ("TOURNEO", "COASTER")
                    count = min(cfg["seats"], 10) if passengers else 0
                    goods = (
                        "passengers"
                        if passengers
                        else ("glass" if "glass" in cfg["goods"] else "electronics")
                    )
                    kg = 0 if passengers else round(vehicle["kg"] * 0.45)
                    vol = 0 if passengers else round(vehicle["m3"] * 0.4, 2)
                    amount, currency = (3200, "PLN") if vid == "TRUCK" else (16500, "UAH")
                    o = dict(
                        id=i,
                        a=a,
                        b=b,
                        goods=goods,
                        passengers=count,
                        kind="passenger" if passengers else "cargo",
                        kg=kg,
                        m3=vol,
                        amount=amount,
                        currency=currency,
                        revenue=to_eur(amount, currency),
                        early=0,
                        late=140,
                        due=190,
                        offered_vehicle=vid,
                    )
                    store._insert(o, "partners")
            store.db.execute("INSERT INTO demo_versions VALUES ('portals-16')")
        store._notify(True)


def driver_vehicle(store, driver, required=True):
    if driver not in store.drivers():
        raise ValueError("Choose a driver")
    vehicle = next((v for v in store.vehicles() if v["driver"] == driver), None)
    if not vehicle and required:
        raise ValueError("Assign a driver before dispatch")
    return vehicle


def legs(route):
    return [
        {k: e[k] for k in ("from", "to", "km", "type", "start", "end", "cost") if k in e}
        for e in route["events"]
        if "km" in e
    ]


def route_offer(route, by_id):
    return dict(
        order_ids=route["orders"],
        stops=[by_id[i] for i in route["orders"]],
        profit=route["profit"],
        revenue=route["revenue"],
        km=route["km"],
        hours=route["hours"],
        useful_pct=route["useful_pct"],
        legs=legs(route),
        empty_km=route["empty_km"],
    )


def backhaul_value(baseline, plan, vehicle, order):
    """Compare two complete routes returning to the same base, including empty pickup travel."""
    base = vehicle["base"]
    if not baseline["return_empty_km"] or (
        shortest_distance(order["b"], base)[0] >= shortest_distance(order["a"], base)[0]
    ):
        return None
    gain = round(plan["profit"] - baseline["profit"], 2)
    saved = round(baseline["empty_km"] - plan["empty_km"], 2)
    if gain <= 0 or saved <= 0:
        return None
    return dict(
        order_id=order["id"],
        extra_profit=gain,
        empty_saved=saved,
        before_empty_km=baseline["empty_km"],
        after_empty_km=plan["empty_km"],
    )


def return_pairs(vehicle, singles, by_id, traffic):
    base = vehicle["base"]
    inbound = [
        o
        for o in by_id.values()
        if shortest_distance(o["b"], base)[0] < shortest_distance(o["a"], base)[0]
    ]
    for outbound in singles:
        first = by_id[outbound["orders"][0]]
        if not outbound["return_empty_km"]:
            continue
        possible = []
        for order in inbound:
            if order["id"] == first["id"]:
                continue
            empty = (
                shortest_distance(first["b"], order["a"])[0]
                + shortest_distance(order["b"], base)[0]
            )
            if empty < outbound["return_empty_km"]:
                possible.append((empty, -order["revenue"], order["id"]))
        # Test the four least-empty connections per outbound, including jobs outside the chain shortlist.
        for _, _, oid in sorted(possible)[:4]:
            order = by_id[oid]
            pair = evaluate(vehicle, [first, order], traffic=traffic)
            if pair and (gain := backhaul_value(outbound, pair, vehicle, order)):
                yield pair | {"backhaul": gain}


def idle_offers(store, vehicle, available):
    candidates = [o for o in available if fits(vehicle, o)]
    by_id = {o["id"]: o for o in candidates}
    singles = sorted(
        (r for o in candidates if (r := evaluate(vehicle, [o], traffic=store.traffic))),
        key=route_rank,
    )
    ranked = optimize(candidates, vehicles=[vehicle], traffic=store.traffic)[vehicle["id"]][
        "routes"
    ]
    submitted = [r for r in singles if submitted_order(by_id[r["orders"][0]])][:3]
    local = [r for r in singles if by_id[r["orders"][0]].get("offered_vehicle") == vehicle["id"]][
        :2
    ]
    choices = {
        tuple(r["orders"]): r
        for r in singles[:3]
        + ranked[:2]
        + submitted
        + local
        + heapq.nsmallest(2, return_pairs(vehicle, singles, by_id, store.traffic), key=route_rank)
    }
    recommendations = []
    for plan in sorted(choices.values(), key=route_rank):
        if plan["profit"] <= 0:
            continue
        offer = route_offer(plan, by_id)
        if plan.get("backhaul"):
            offer["backhaul"] = plan["backhaul"]
        elif len(offer["stops"]) > 1:
            baseline = evaluate(vehicle, offer["stops"][:-1], traffic=store.traffic)
            if baseline:
                offer["backhaul"] = backhaul_value(baseline, plan, vehicle, offer["stops"][-1])
        recommendations.append(offer)
    actions = {r["orders"][0]: dict(action="start", profit=r["profit"]) for r in singles}
    return recommendations, actions


def committed_legs(route, elapsed):
    return [
        (
            e["from"],
            e["to"],
            e.get("order_id"),
            round(e["start"], 5),
            round(min(e["end"], elapsed), 5),
        )
        for e in route["events"]
        if "km" in e and e["start"] < elapsed
    ]


def insertion_options(store, trip, candidates, only_slot=None):
    if len(trip["orders"]) >= 8 or trip.get("model") != 4:
        return []
    elapsed = max(0, (time.time() - trip["started"]) * trip["speed"])
    original = trip["route"]
    orders = trip["orders"]
    vehicle = trip["vehicle"]
    if elapsed >= original["hours"]:
        return []
    locked = sum(e["type"] == "assignment" and e["end"] <= elapsed for e in original["events"])
    before = committed_legs(original, elapsed)
    remaining = max(0, original["km"] - store.position(trip)["driven"])
    max_detour = max(12, min(60, remaining * 0.20))
    result = []
    for order in candidates:
        if not fits(vehicle, order):
            continue
        best = None
        for slot in range(locked, len(orders) + 1):
            if only_slot is not None and slot != only_slot:
                continue
            seq = orders[:slot] + [order] + orders[slot:]
            plan = evaluate(vehicle, seq, **trip["scenario"])
            if not plan:
                continue
            for report in trip.get("reports", []):
                plan = apply_report(plan, report)
            if committed_legs(plan, elapsed) != before or not store.meets_deadlines(plan, seq):
                continue
            pickup = next(
                e for e in plan["events"] if e["type"] == "pickup" and e["for_order"] == order["id"]
            )
            if pickup["end"] < elapsed:
                continue
            constraints = trip.get("constraints", {})
            if plan["useful_pct"] < constraints.get("min_useful", 0) or (
                constraints.get("require_backhaul") and not plan["paid_return"]
            ):
                continue
            profit = round(plan["profit"] - original["profit"], 2)
            km = round(plan["km"] - original["km"], 2)
            if profit <= 0 or km > max_detour:
                continue
            offer = dict(
                order=order,
                slot=slot,
                profit=profit,
                km=km,
                hours=plan["hours"] - original["hours"],
                eta=pickup["end"] - elapsed,
                after=orders[slot - 1]["b"] if slot else vehicle["base"],
                plan=plan,
                backhaul=backhaul_value(original, plan, vehicle, order)
                if slot == len(orders)
                else None,
            )
            if best is None or route_rank(plan) < route_rank(best["plan"]):
                best = offer
        if best:
            result.append(best)
    return sorted(
        result,
        key=lambda x: (-x["profit"], x["plan"]["empty_km"], x["plan"]["hours"], x["order"]["id"]),
    )


def driver_bookings(store, state, trips, actions, search, page, selection):
    """Rank the whole open board before paging. Fetch only the requested slice of history."""
    size = 6
    if not 0 <= page <= 2**31 - 1 or selection not in ("all", "eligible", "ineligible", "assigned"):
        raise ValueError("Invalid order board filter or page")
    # SQLite upper() is ASCII-only. Casefold the small, open pool in Python.
    query = search.strip().casefold()
    rows = store.db.execute(
        f"SELECT id,payload FROM orders WHERE status='available' AND {SUBMITTED} ORDER BY rowid DESC"
    )
    vehicle = (state["trip"] or {}).get("vehicle") or state["vehicle"]
    items = []
    for row in rows:
        order = dict(json.loads(row["payload"]), id=row["id"])
        if selection == "assigned" or query not in order["id"].casefold():
            continue
        action = actions.get(order["id"])
        if (selection == "eligible" and not action) or (selection == "ineligible" and action):
            continue
        item = dict(order=order, status="available")
        if action:
            item.update(action)
        elif not store.source_enabled[order["source"]]:
            item["reason"] = "paused"
        elif not vehicle:
            item["reason"] = "no_vehicle"
        elif not fits(vehicle, order):
            item["reason"] = "equipment"
        else:
            item["reason"] = "current_trip" if state["trip"] else "route"
        items.append(item)
    items.sort(key=lambda i: ("action" not in i, -i.get("profit", 0)))
    start = page * size
    result = items[start : start + size + 1]
    if selection in ("all", "assigned") and len(result) <= size:
        history = store.db.execute(
            f"""SELECT o.id, o.payload, o.status, p.driver_id
            FROM orders o LEFT JOIN payments p ON p.order_id=o.id
            WHERE o.status IN ('reserved','completed') AND {SUBMITTED} AND instr(casefold(o.id),?)>0
            ORDER BY CASE o.status WHEN 'reserved' THEN 0 ELSE 1 END, o.rowid DESC LIMIT ? OFFSET ?""",
            (query, size + 1 - len(result), max(0, start - len(items))),
        )
        assigned = {str(o["id"]): t.get("driver") for t in trips for o in t["orders"]}
        names = store.drivers()
        for row in history:
            order = dict(json.loads(row["payload"]), id=row["id"])
            driver = row["driver_id"] or assigned.get(order["id"])
            result.append(
                dict(
                    order=order, status=row["status"], driver=driver, driver_name=names.get(driver)
                )
            )
    return dict(items=result[:size], page=page, has_more=len(result) > size, filter=selection)


def driver_state(
    store, driver, with_offers=True, booking_search="", booking_page=0, booking_filter="all"
):
    with store.lock:
        v = driver_vehicle(store, driver, required=False)
        trips = store.trip_plans()
        trip = next((t for t in trips if v and t["vehicle_id"] == v["id"]), None)
        position = store.position(trip) if trip else None
        data = dict(
            driver=driver,
            drivers={driver: store.drivers()[driver]},
            vehicle=v,
            trip=trip,
            position=position,
            revision=store.revision,
            traffic=store.traffic,
            received=store.driver_receipts(driver),
            fleet=[
                dict(x, busy=any(t["vehicle_id"] == x["id"] for t in trips))
                for x in store.vehicles()
                if x["driver"] in (None, driver)
            ],
        )
        if with_offers:
            actions = {}
            available = [
                o for o in store.orders("available") if store.source_enabled.get(o["source"], True)
            ]
            if not v:
                data["offers"] = []
            elif trip:
                options = insertion_options(store, trip, available)
                data["offers"] = [
                    {k: v for k, v in option.items() if k != "plan"}
                    | {"preview_legs": legs(option["plan"])}
                    for option in options[:4]
                ]
                actions = {
                    opt["order"]["id"]: dict(action="add", slot=opt["slot"], profit=opt["profit"])
                    for opt in options
                }
            else:
                if v["id"] not in store.idle_offers:
                    store.idle_offers[v["id"]] = idle_offers(store, v, available)
                data["offers"], actions = store.idle_offers[v["id"]]
            data["bookings"] = driver_bookings(
                store, data, trips, actions, booking_search, booking_page, booking_filter
            )
        elif not v:
            data["offers"] = []
        return data


def accept_stop(store, driver, trip_id, order_id, slot):
    with store.lock:
        trip = store._trip(trip_id)
        v = driver_vehicle(store, driver)
        if trip["vehicle_id"] != v["id"] or trip["status"] != "active":
            raise ValueError("Select your active trip")
        orders = [
            o
            for o in store.orders("available")
            if o["id"] == order_id and store.source_enabled[o["source"]]
        ]
        options = insertion_options(store, trip, orders, only_slot=slot)
        if not options:
            raise ValueError("This stop is no longer feasible along the remaining route")
        chosen = options[0]
        trip["orders"].insert(chosen["slot"], chosen["order"])
        trip["route"] = chosen["plan"]
        with store.db:
            store.db.execute("UPDATE orders SET status='reserved' WHERE id=?", (order_id,))
            store.db.execute("UPDATE trips SET payload=? WHERE id=?", (json.dumps(trip), trip_id))
        store._notify(True)
        return {"id": trip_id, "order_id": order_id, "profit": chosen["profit"]}


def report_incident(store, trip_id, kind, minutes, driver=None):
    if (
        kind not in ("congestion", "roadworks", "rain")
        or type(minutes) is not int
        or not 1 <= minutes <= 180
    ):
        raise ValueError("Choose a road event lasting 1–180 minutes")
    with store.lock:
        trip = store._trip(trip_id)
        if driver and driver_vehicle(store, driver)["id"] != trip["vehicle_id"]:
            raise ValueError("Select your active trip")
        pos = store.position(trip)
        if trip["status"] != "active" or pos["remaining"] <= 0:
            raise ValueError("The trip has finished")
        if pos["incident"] and pos["incident"].get("reported"):
            raise ValueError("A reported delay is already in progress")
        report = dict(kind=kind, minutes=minutes, at=pos["elapsed"], lat=pos["lat"], lon=pos["lon"])
        trip.setdefault("reports", []).append(report)
        trip["route"] = apply_report(trip["route"], report)
        with store.db:
            store.db.execute("UPDATE trips SET payload=? WHERE id=?", (json.dumps(trip), trip_id))
        store._notify(True)
        return report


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


def quote_legs(segments, kind):
    return [{"from": a, "to": b, "type": kind} for a, b in segments]


def quote(store, data):
    typ = data.get("kind", "cargo")
    curr = data.get("currency", "UAH")
    if curr not in SUPPORTED:
        raise ValueError("Unsupported currency")
    order = validate_order(
        dict(
            id="QUOTE",
            a=data.get("a"),
            b=data.get("b"),
            kind=typ,
            goods=data.get("goods", "passengers" if typ == "passenger" else "general"),
            passengers=data.get("passengers", 0),
            lift_load_kg=data.get("lift_load_kg", 0),
            needs_pallet_jack=data.get("needs_pallet_jack", False),
            kg=data.get("kg", 0),
            m3=data.get("m3", 0),
            service_hours=data.get("service_hours", 0),
            skill="electric" if typ == "service" else None,
            early=data.get("early", 0),
            late=data.get("late", 48),
            due=data.get("due", 96),
            revenue=1,
        )
    )
    vehicles = [v for v in store.vehicles() if v.get("driver") and fits(v, order)]
    if not vehicles:
        raise ValueError("No vehicle is equipped for this load or passenger count")
    # Customer distance is the minimum-distance path among the curated OSM corridors.
    km, segments = shortest_distance(order["a"], order["b"])
    if typ == "passenger":
        eur = 46 + km * (0.42 + 0.18 * order["passengers"])
    elif typ == "service":
        eur = 35 + 0.60 * km + 14 * order["service_hours"]
    else:
        factor = {"glass": 1.35, "electronics": 1.20, "general": 1}[order["goods"]]
        eur = 40 + factor * km * (0.68 + 0.00008 * order["kg"] + 0.006 * order["m3"])
    rates = snapshot()
    amount = round(eur * rates["rates"][curr], 2)
    order.update(amount=amount, currency=curr, revenue=to_eur(amount, curr, rates["rates"]))
    return dict(
        order=order,
        km=round(km, 2),
        legs=quote_legs(segments, typ),
        vehicles=[v["id"] for v in vehicles],
        vehicle_models=[v["name"] for v in vehicles],
        rate_date=rates["date"],
        map_date=ATLAS["retrieved"],
    )


def book(store, owner, data):
    request_id = data.get("request_id")
    if not isinstance(request_id, str) or not 8 <= len(request_id) <= 70:
        raise ValueError("Missing booking reference")
    with store.lock:
        prior = store.db.execute(
            "SELECT order_id FROM client_orders WHERE owner=? AND request_id=?", (owner, request_id)
        ).fetchone()
        if prior:
            return {"id": prior[0]}
        q = quote(store, data)
        o = q["order"]
        o.update(id="CF-" + uuid4().hex[:8].upper(), submitted_by="client")
        if data.get("accepted_amount") != o["amount"]:
            raise ValueError("Please review the updated fare")
        count = store.db.execute("SELECT COUNT(*) FROM orders WHERE status='available'").fetchone()[
            0
        ]
        if count >= 100:
            raise ValueError("The exchange is full. Try again after the next dispatch.")
        with store.db:
            store._insert(o, "client")
            store.db.execute(
                "INSERT INTO client_orders VALUES (?,?,?)", (owner, request_id, o["id"])
            )
        store._notify(True)
        return {"id": o["id"]}


def client_state(store, owner):
    with store.lock:
        rows = store.db.execute(
            """SELECT o.payload,o.status,p.paid_at,t.payload AS completed_trip
            FROM client_orders c JOIN orders o ON c.order_id=o.id
            LEFT JOIN payments p ON p.order_id=o.id LEFT JOIN trips t ON t.id=p.trip_id
            WHERE c.owner=? ORDER BY o.rowid DESC""",
            (owner,),
        ).fetchall()
        active = {o["id"]: t for t in store.trip_plans() for o in t["orders"]}
        bookings = []
        for row in rows:
            o = json.loads(row[0])
            item = dict(order=o, status=row[1], paid_at=row[2])
            trip = active.get(o["id"]) or (json.loads(row[3]) if row[3] else None)
            if trip:
                item["legs"] = [
                    {"from": e["from"], "to": e["to"], "type": e["type"]}
                    for e in trip["route"]["events"]
                    if "km" in e and e.get("order_id") == o["id"]
                ]
            else:
                _, segments = shortest_distance(o["a"], o["b"])
                item["legs"] = quote_legs(segments, o["kind"])
            if trip and row[1] == "reserved":
                p = store.position(trip)
                delivery = next(
                    e
                    for e in trip["route"]["events"]
                    if e.get("type") == "delivered" and e["id"] == o["id"]
                )
                item.update(
                    driver=trip.get("driver", store.vehicle(trip["vehicle_id"])["driver"]),
                    vehicle=trip["vehicle_id"],
                    position={
                        k: p[k]
                        for k in (
                            "lat",
                            "lon",
                            "vehicle_id",
                            "vehicle_name",
                            "plate",
                            "phase",
                            "from_city",
                            "next_city",
                            "road_speed_kmh",
                            "leg_progress",
                        )
                    }
                    | {"delivery_remaining": max(0, delivery["end"] - p["elapsed"])},
                    remaining=max(0, delivery["end"] - p["elapsed"]),
                    late=delivery["end"] > o["due"],
                )
            if item.get("driver"):
                item["driver_name"] = store.drivers().get(item["driver"])
                spec = trip.get("vehicle") or store.vehicle(trip["vehicle_id"])
                item["vehicle_name"] = spec["name"]
                item["plate"] = spec["plate"]
            bookings.append(item)
        return {"bookings": bookings, "revision": store.revision}


def worked_example(store):
    van = next(v for v in SIMULATION_VEHICLES if v["id"] == "VAN")
    vehicle = dict(van, base="VinnytsiaStation", goods=["electronics"])
    order = validate_order(
        dict(
            id="EX-01",
            a="VinnytsiaStation",
            b="Stryzhavka",
            goods="electronics",
            kg=140,
            m3=1.6,
            kind="cargo",
            early=0,
            late=48,
            due=96,
            amount=3900,
            currency="UAH",
            revenue=to_eur(3900, "UAH"),
        )
    )
    outbound = evaluate(vehicle, [order])
    inbound = dict(
        order, id="EX-02", a=order["b"], b=order["a"], amount=3300, revenue=to_eur(3300, "UAH")
    )
    paired = evaluate(vehicle, [order, inbound])
    return dict(
        order=order,
        vehicle=vehicle,
        scenario=dict(price=1.6, traffic="typical", return_base=True),
        route=outbound,
        return_example=dict(
            order=inbound,
            route=paired,
            comparison=backhaul_value(outbound, paired, vehicle, inbound),
        ),
        map_date=ATLAS["retrieved"],
        fx=snapshot(),
    )
