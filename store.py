"""Thread-safe, persistent demo exchange, driver agents and payment ledger."""

import json
import random
import sqlite3
import threading
import time
from datetime import datetime, timezone
from uuid import uuid4

from currencies import snapshot, to_eur
from engine import (
    CITIES,
    SIMULATION_VEHICLES,
    evaluate,
    optimize,
    parse,
    validate_order,
)
from fleet import DRIVERS, FITTINGS, FLEET, apply_report, fits, minimum_cargo_fill
from freight import (
    MARKET_SIZE,
    ORDINARY_LIMIT,
    cargo_fare,
    distance_band,
    lanes,
    longhaul_order,
    market_lanes,
    opening_loads,
    passenger_fare,
)
from accounts import Accounts
import registration
from geography import location

# Only interactive submissions belong on the driver order board. The source fallback
# keeps client bookings and manual/text orders created by older deployments visible.
SUBMITTED = """(json_extract(payload,'$.submitted_by')='operator' OR
                 json_extract(payload,'$.source') IN ('client','manual','text'))"""
HUMAN_CLAIM_SECONDS = 90

SOURCES = [
    dict(
        id="exchange",
        name="Cargo exchange",
        short="EX",
        description="Simulated domestic freight board",
        color="orange",
    ),
    dict(
        id="partners",
        name="Partner network",
        short="PN",
        description="Simulated warehouse & business API",
        color="blue",
    ),
    dict(
        id="dispatch",
        name="Dispatch inbox",
        short="DI",
        description="Simulated dispatcher messages",
        color="purple",
    ),
    dict(
        id="text",
        name="Text intake",
        short="TX",
        description="Orders reviewed from free-text messages",
        color="green",
    ),
    dict(
        id="manual",
        name="Manual orders",
        short="MO",
        description="Orders created in this workspace",
        color="gray",
    ),
    dict(
        id="client",
        name="Client bookings",
        short="CL",
        description="Orders placed in the client portal",
        color="blue",
    ),
]
SEED = [
    "UA1 | Kyiv -> Vinnytsia | 16500 UAH | 800 kg | 8 m3 | 0-30 h | due 50 h",
    "UA2 | Vinnytsia -> Lviv | 22500 UAH | 900 kg | 9 m3 | 0-60 h | due 90 h",
    "UA3 | Lviv -> Kyiv | 35000 UAH | 1000 kg | 10 m3 | 0-100 h | due 150 h",
    "UA4 | Lviv -> Ternopil | 14000 UAH | 6000 kg | 30 m3 | 0-40 h | due 70 h",
    "UA5 | Ternopil -> Odesa | 42000 UAH | 6500 kg | 32 m3 | 0-90 h | due 130 h",
    "UA6 | Odesa -> Lviv | 48000 UAH | 5500 kg | 28 m3 | 0-140 h | due 185 h",
    "UA7 | Kyiv -> Dnipro | 48000 UAH | 18000 kg | 75 m3 | 0-45 h | due 80 h",
    "UA8 | Dnipro -> Lviv | 118000 UAH | 19000 kg | 80 m3 | 0-100 h | due 140 h",
    "UA9 | Lviv -> Kyiv | 67000 UAH | 19500 kg | 78 m3 | 0-140 h | due 190 h",
    "UA10 | Odesa -> Kyiv | 25000 UAH | 600 kg | 6 m3 | 0-50 h | due 90 h",
    "US1 | Kyiv -> Zhytomyr | 12500 UAH | 0 kg | 0 m3 | 0-40 h | due 60 h | service electric 2 h",
    "US2 | Zhytomyr -> Vinnytsia | 15000 UAH | 0 kg | 0 m3 | 0-90 h | due 120 h | service electric 3 h",
    "US3 | Vinnytsia -> Kyiv | 16500 UAH | 0 kg | 0 m3 | 0-150 h | due 180 h | service electric 1 h",
    "EU1 | Lviv -> Warsaw | 5200 PLN | 900 kg | 9 m3 | 0-50 h | due 90 h",
    "EU2 | Warsaw -> Lviv | 6300 PLN | 1000 kg | 10 m3 | 0-100 h | due 150 h",
    "MD1 | Odesa -> Chisinau | 12500 MDL | 700 kg | 7 m3 | 0-50 h | due 85 h",
    "MD2 | Chisinau -> Odesa | 14500 MDL | 800 kg | 8 m3 | 0-100 h | due 140 h",
]


def submitted_order(order):
    return order.get("submitted_by") == "operator" or order["source"] in (
        "client",
        "manual",
        "text",
    )


def utc_now():
    return datetime.now(timezone.utc).isoformat()


class Store:
    def __init__(self, path):
        self.lock = threading.RLock()
        self.changed = threading.Condition(self.lock)
        self.db = sqlite3.connect(str(path), check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.create_function("casefold", 1, str.casefold, deterministic=True)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'available');
            CREATE TABLE IF NOT EXISTS trips (id TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active');
            CREATE TABLE IF NOT EXISTS payments (order_id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, vehicle_id TEXT NOT NULL, amount REAL NOT NULL, currency TEXT NOT NULL, original_amount REAL NOT NULL, paid_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS fleet_profiles (vehicle_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS client_orders (owner TEXT NOT NULL, request_id TEXT NOT NULL, order_id TEXT NOT NULL UNIQUE, PRIMARY KEY(owner,request_id));
            CREATE TABLE IF NOT EXISTS registered_drivers (id TEXT PRIMARY KEY,uk TEXT NOT NULL,en TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS registered_vehicles (id TEXT PRIMARY KEY,plate_key TEXT NOT NULL UNIQUE,payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS registration_requests (request_id TEXT PRIMARY KEY, input TEXT NOT NULL, result TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS demo_versions (version TEXT PRIMARY KEY);
            CREATE INDEX IF NOT EXISTS orders_by_status ON orders(status);
        """)
        self.revision = self.order_revision = 1
        self.idle_offers = {}
        self.feed_enabled, self.agents_enabled = True, True
        self.source_enabled = {s["id"]: True for s in SOURCES}
        self.next_batch = time.time() + 5
        self.feed_batches = 0
        self.speed = 0.15  # 9 simulated minutes per real second for fleet agents
        self.manual_speed = 1 / 30  # 2 simulated minutes per real second on manually started trips
        self.stop_event = threading.Event()
        self.worker = None
        self.traffic = "typical"
        self.accounts = Accounts(self)
        self.db.execute(
            f"CREATE INDEX IF NOT EXISTS submitted_by_status ON orders(status) WHERE {SUBMITTED}"
        )
        self._migrate_trip_pace()
        if "driver_id" not in {r["name"] for r in self.db.execute("PRAGMA table_info(payments)")}:
            with self.db:
                self.db.execute("ALTER TABLE payments ADD COLUMN driver_id TEXT")
                self.db.execute("""UPDATE payments SET driver_id=(
                    SELECT json_extract(t.payload,'$.driver') FROM trips t WHERE t.id=payments.trip_id
                )""")
                self.db.executemany(
                    "UPDATE payments SET driver_id=? WHERE vehicle_id=? AND driver_id IS NULL",
                    [(cfg["driver"], vid) for vid, cfg in FLEET.items()],
                )
        self.db.execute("CREATE INDEX IF NOT EXISTS payments_by_driver ON payments(driver_id)")
        self.longhaul_enabled = bool(
            self.db.execute("SELECT 1 FROM demo_versions WHERE version='longhaul-v1'").fetchone()
        )
        if not self.db.execute("SELECT 1 FROM orders LIMIT 1").fetchone():
            for i, line in enumerate(SEED):
                self._insert(parse(line), SOURCES[i % 3]["id"], line)
            self.db.commit()

    def _migrate_trip_pace(self):
        with self.db:
            if self.db.execute(
                "SELECT 1 FROM demo_versions WHERE version='trip-pace-2'"
            ).fetchone():
                return
            now = time.time()
            for trip in self.trip_plans():
                speed = self.speed if trip["agent"] else self.manual_speed
                elapsed = max(0, now - trip["started"]) * trip["speed"]
                trip.update(started=now - elapsed / speed, speed=speed)
                self.db.execute(
                    "UPDATE trips SET payload=? WHERE id=?", (json.dumps(trip), trip["id"])
                )
            self.db.execute("INSERT INTO demo_versions VALUES ('trip-pace-2')")

    def vehicles(self):
        with self.lock:
            profiles = {
                r[0]: json.loads(r[1]) for r in self.db.execute("SELECT * FROM fleet_profiles")
            }
            builtins = [
                {
                    "automatic": True,
                    "tail_lift_kg": FITTINGS.get(v["id"], (0, False))[0],
                    "pallet_jack": FITTINGS.get(v["id"], (0, False))[1],
                }
                | v
                | FLEET[v["id"]]
                | {"supported_goods": FLEET[v["id"]]["goods"]}
                for v in SIMULATION_VEHICLES
            ]
            added = [
                json.loads(row[0])
                for row in self.db.execute("SELECT payload FROM registered_vehicles ORDER BY rowid")
            ]
            merged = [v | profiles.get(v["id"], {}) for v in builtins + added]
            return [v | {"min_cargo_fill": minimum_cargo_fill(v["kg"])} for v in merged]

    def drivers(self):
        with self.lock:
            return dict(DRIVERS) | {
                r[0]: dict(uk=r[1], en=r[2])
                for r in self.db.execute("SELECT id,uk,en FROM registered_drivers ORDER BY rowid")
            }

    def register(self, data, signed_driver=None):
        request_id = registration.text_field(data.get("request_id"), "registration reference", 100)
        if signed_driver:
            if data.get("driver") is not None or not isinstance(data.get("vehicle"), dict):
                raise ValueError("Register a vehicle for your own driver account")
            request_id = signed_driver + ":" + request_id
        payload = json.dumps(data, sort_keys=True, ensure_ascii=False)
        with self.lock, self.db:
            old = self.db.execute(
                "SELECT input,result FROM registration_requests WHERE request_id=?", (request_id,)
            ).fetchone()
            if old:
                if old[0] != payload:
                    raise ValueError("Registration reference already used for different details")
                return json.loads(old[1])
            driver, vehicle = data.get("driver"), data.get("vehicle")
            if not any(isinstance(x, dict) for x in (driver, vehicle)) or any(
                x is not None and not isinstance(x, dict) for x in (driver, vehicle)
            ):
                raise ValueError("Choose a driver or vehicle to register")
            driver_id = None
            vehicle_id = None
            if driver is not None:
                driver_id, names = registration.new_driver(driver)
                self.db.execute(
                    "INSERT INTO registered_drivers VALUES (?,?,?)",
                    (driver_id, names["uk"], names["en"]),
                )
            if vehicle is not None:
                v = registration.new_vehicle(vehicle)
                key = registration.plate_key(v["plate"])
                if any(registration.plate_key(x["plate"]) == key for x in self.vehicles()):
                    raise ValueError("This number plate is already registered")
                v["driver"] = driver_id
                if signed_driver and not any(x["driver"] == signed_driver for x in self.vehicles()):
                    v["driver"] = signed_driver
                vehicle_id = v["id"]
                self.db.execute(
                    "INSERT INTO registered_vehicles VALUES (?,?,?)",
                    (vehicle_id, key, json.dumps(v)),
                )
            result = {"driver_id": driver_id, "vehicle_id": vehicle_id}
            self.db.execute(
                "INSERT INTO registration_requests VALUES (?,?,?)",
                (request_id, payload, json.dumps(result)),
            )
            self._notify(True)
            return result

    def vehicle(self, vehicle_id):
        vehicle = next((v for v in self.vehicles() if v["id"] == vehicle_id), None)
        if not vehicle:
            raise ValueError("Unknown vehicle")
        return vehicle

    def save_vehicle(self, vehicle_id, changes):
        with self.lock:
            vehicle = self.vehicle(vehicle_id)
            if not isinstance(changes, dict) or set(changes) - {
                "goods",
                "seats",
                "automatic",
                "tail_lift_kg",
                "pallet_jack",
            }:
                raise ValueError("Invalid vehicle configuration")
            seats = changes.get("seats", vehicle["seats"])
            goods = changes.get("goods", vehicle["goods"])
            if type(seats) is not int or not 0 <= seats <= vehicle["max_seats"]:
                raise ValueError("Seat count exceeds the vehicle specification")
            if not isinstance(goods, list) or not all(
                isinstance(g, str) and g in vehicle["supported_goods"] for g in goods
            ):
                raise ValueError("This vehicle does not have the requested equipment")
            if not isinstance(changes.get("automatic", True), bool):
                raise ValueError("Invalid dispatch mode")
            registration.number(
                changes.get("tail_lift_kg", vehicle["tail_lift_kg"]), "tail lift capacity"
            )
            if type(changes.get("pallet_jack", False)) is not bool:
                raise ValueError("Check the pallet truck option")
            self._write_profile(vehicle_id, changes)
            self.db.commit()
            self._notify(True)
            return self.vehicle(vehicle_id)

    def _write_profile(self, vehicle_id, changes):
        row = self.db.execute(
            "SELECT payload FROM fleet_profiles WHERE vehicle_id=?", (vehicle_id,)
        ).fetchone()
        profile = (json.loads(row[0]) if row else {}) | changes
        self.db.execute(
            "INSERT OR REPLACE INTO fleet_profiles VALUES (?,?)", (vehicle_id, json.dumps(profile))
        )

    def assign_vehicle(self, driver_id, vehicle_id):
        with self.lock:
            current = next((v for v in self.vehicles() if v["driver"] == driver_id), None)
            target = self.vehicle(vehicle_id)
            if driver_id not in self.drivers():
                raise ValueError("Unknown driver")
            if not current and target["driver"]:
                raise ValueError("Choose an unassigned vehicle")
            if current and current["id"] == vehicle_id:
                return target
            if any(
                t["vehicle_id"] in (current["id"] if current else None, vehicle_id)
                for t in self.trip_plans()
            ):
                raise ValueError(
                    "Both vehicles must finish their current trips before exchanging keys"
                )
            with self.db:
                if current:
                    self._write_profile(current["id"], {"driver": target["driver"]})
                self._write_profile(vehicle_id, {"driver": driver_id, "automatic": False})
            self._notify(True)
            return self.vehicle(vehicle_id)

    def _notify(self, orders=False):
        self.revision += 1
        if orders:
            self.order_revision += 1
            self.idle_offers.clear()
        self.changed.notify_all()

    def _insert(self, order, source, text="", generated=False):
        order = validate_order(order)
        order.update(source=source, text=text, generated=generated, created_at=utc_now())
        self.db.execute(
            "INSERT INTO orders(id,payload) VALUES (?,?)", (order["id"], json.dumps(order))
        )
        return order

    def orders(self, status=None):
        with self.lock:
            if status is None:
                rows = self.db.execute(
                    "SELECT id,payload,status FROM orders WHERE status != 'archived' ORDER BY rowid DESC"
                )
            else:
                rows = self.db.execute(
                    "SELECT id,payload,status FROM orders WHERE status=? ORDER BY rowid DESC",
                    (status,),
                )
            return [
                dict(json.loads(row["payload"]), id=row["id"], status=row["status"]) for row in rows
            ]

    def ordinary_pool_full(self):
        count = self.db.execute("""SELECT COUNT(*) FROM orders WHERE status='available'
            AND json_extract(payload,'$.market') IS NOT 'longhaul'""").fetchone()[0]
        return count >= ORDINARY_LIMIT

    def prepare_longhaul(self):
        with self.lock:
            if self.longhaul_enabled:
                return
            with self.db:
                # Supersede only the old, unused system fixtures. Active trips keep their snapshot.
                self.db.execute("""UPDATE orders SET status='archived' WHERE status='available'
                    AND id IN ('TR-SEMI-1','TR-SEMI-2','TR-SCANIA-1','TR-SCANIA-2')
                    AND json_extract(payload,'$.source')='partners'
                    AND json_extract(payload,'$.submitted_by') IS NULL""")
                for order in opening_loads():
                    # Preserve a pre-existing, manually assigned order reference on upgrade.
                    if self.db.execute(
                        "SELECT 1 FROM orders WHERE id=?", (order["id"],)
                    ).fetchone():
                        order = dict(order, id="FTL-" + uuid4().hex[:12].upper())
                    self._insert(order, "exchange", generated=True)
                self.db.execute("INSERT INTO demo_versions VALUES ('longhaul-v1')")
            self.longhaul_enabled = True
            self._notify(True)

    def add(self, order, source="manual", text=""):
        if source not in self.source_enabled:
            raise ValueError("Unknown order source")
        with self.lock:
            if self.ordinary_pool_full():
                raise ValueError("The exchange has reached its limit for ordinary orders.")
            order = {k: v for k, v in order.items() if k not in ("market", "loaded_km")}
            try:
                result = self._insert(dict(order, submitted_by="operator"), source, text)
                self.db.commit()
            except sqlite3.IntegrityError:
                self.db.rollback()
                raise ValueError("That order ID already exists") from None
            self._notify(True)
            return result

    def configure(self, data):
        with self.lock:
            if data.get("traffic", self.traffic) not in ("clear", "typical", "busy"):
                raise ValueError("Unknown traffic scenario")
            if "sources" in data and (
                not isinstance(data["sources"], dict)
                or any(
                    key not in self.source_enabled or not isinstance(value, bool)
                    for key, value in data["sources"].items()
                )
            ):
                raise ValueError("Invalid source setting")
            if any(key in data and not isinstance(data[key], bool) for key in ("feed", "agents")):
                raise ValueError("Feed and agent settings must be booleans")
            for key, attr in (("feed", "feed_enabled"), ("agents", "agents_enabled")):
                if key in data:
                    setattr(self, attr, data[key])
            if "sources" in data:
                for key, value in data["sources"].items():
                    self.source_enabled[key] = value
            self.traffic = data.get("traffic", self.traffic)
            self._notify(True)
            return self.settings()

    def settings(self):
        return dict(
            feed=self.feed_enabled,
            agents=self.agents_enabled,
            traffic=self.traffic,
            sources=[dict(s, enabled=self.source_enabled[s["id"]]) for s in SOURCES],
            interval=5,
            next_batch=max(0, self.next_batch - time.time()),
            speed=self.speed,
            simulation=True,
        )

    def _feed_order(self, vehicle, lane, source, dedicated=False):
        a, b, km = lane
        goods = random.choice(
            [
                g
                for g in vehicle["goods"]
                if (vehicle["seats"] if g == "passengers" else vehicle["kg"] and vehicle["m3"])
            ]
        )
        passengers = random.randint(1, vehicle["seats"]) if goods == "passengers" else 0
        kg = volume = 0
        if passengers:
            fare = passenger_fare(km, passengers)
        elif (
            vehicle["kg"] < 1000
            and random.random() < 0.45
            and vehicle["kg"] >= 10
            and vehicle["m3"] >= 0.12
        ):
            kg, volume = random.randint(1, 10), round(random.uniform(0.01, 0.12), 2)
            fare = cargo_fare(km, kg, volume, goods)
        else:
            heavy = vehicle["kg"] >= 12000
            fill = random.uniform(0.82, 0.98) if heavy else random.uniform(0.30, 0.88)
            kg = min(vehicle["kg"], max(0.01, round(vehicle["kg"] * fill, 2)))
            volume = min(
                vehicle["m3"],
                max(0.01, round(vehicle["m3"] * fill * random.uniform(0.8, 1.0), 2)),
            )
            fare = cargo_fare(km, kg, volume, goods)
        if dedicated:
            round_trip = 2 * km * (vehicle["wear"] + vehicle["loaded"] * 1.6 / 100 + 12 / 65) + 65
            fare = max(fare, round_trip * 1.35)
        currency = (
            "UAH" if dedicated else random.choices(["UAH", "EUR", "PLN", "MDL"], [75, 12, 8, 5])[0]
        )
        amount = round(fare * random.uniform(0.95, 1.10) * snapshot()["rates"][currency], 2)
        order = dict(
            id="LIVE-" + uuid4().hex[:16].upper(),
            a=a,
            b=b,
            kg=kg,
            m3=volume,
            loaded_km=km,
            kind="passenger" if passengers else "cargo",
            goods=goods,
            passengers=passengers,
            early=0,
            late=96,
            due=192,
            currency=currency,
            amount=amount,
            revenue=to_eur(amount, currency),
        )
        if dedicated:
            order["offered_vehicle"] = vehicle["id"]
        return self._insert(order, source, generated=True)

    def _partner_offers(self, available, fleet, limit, outbound):
        """Reserve part of the ordinary feed for returning agents at their home depots."""
        if limit <= 0 or not self.agents_enabled or not self.source_enabled["partners"]:
            return []
        finishing = {
            t["vehicle_id"]: t["started"] + t["route"]["hours"] / t["speed"]
            for t in self.trip_plans()
        }
        pending = {o.get("offered_vehicle") for o in available}
        fleet = [v for v in fleet if v["automatic"] and v.get("driver") and v["id"] not in pending]
        random.shuffle(fleet)
        fleet.sort(key=lambda v: finishing.get(v["id"], 0))
        result = []
        for v in fleet:
            band = distance_band(v["kg"])
            choices = lanes(band, v["base"], international=True) if outbound else ()
            if choices:
                outbound = False
            else:
                choices = lanes(band, v["base"])
            if choices:
                result.append(
                    self._feed_order(v, random.choice(choices), "partners", dedicated=True)
                )
            if len(result) == limit:
                break
        return result

    def generate(self):
        with self.lock, self.db:
            enabled = [s for s in ("exchange", "partners", "dispatch") if self.source_enabled[s]]
            if not enabled:
                return []
            available = self.orders("available")
            ordinary = [o for o in available if o.get("market") != "longhaul"]
            restocked = 0
            if self.longhaul_enabled and self.source_enabled["exchange"]:
                restocked = max(0, MARKET_SIZE - (len(available) - len(ordinary)))
                for _ in range(restocked):
                    order = longhaul_order(
                        "FTL-" + uuid4().hex[:12].upper(),
                        random.choice(market_lanes()),
                        random,
                    )
                    self._insert(order, "exchange", generated=True)
            generated = [o for o in reversed(ordinary) if o.get("generated")]
            expired = generated[: max(0, len(ordinary) - 48)]
            self.db.executemany(
                "UPDATE orders SET status='archived' WHERE id=?",
                [(o["id"],) for o in expired],
            )
            count = min(random.randint(2, 3), ORDINARY_LIMIT - len(ordinary) + len(expired))
            heavy_market_open = self.longhaul_enabled and self.source_enabled["exchange"]
            fleet = [
                v
                for v in self.vehicles()
                if (not heavy_market_open or v["kg"] < 12000)
                and any(
                    (v["seats"] if g == "passengers" else v["kg"] and v["m3"]) for g in v["goods"]
                )
            ]
            outbound = self.feed_batches % 3 == 0
            output = self._partner_offers(ordinary, fleet, count - 1, outbound)
            outbound = outbound and all(CITIES[o["b"]]["country"] == "UA" for o in output)
            for _ in range(count - len(output)):
                choices = [
                    (v, routes)
                    for v in fleet
                    if (routes := lanes(distance_band(v["kg"]), international=outbound))
                ]
                if not choices:
                    break
                vehicle, routes = random.choice(choices)
                output.append(
                    self._feed_order(vehicle, random.choice(routes), random.choice(enabled))
                )
                outbound = False
            if output:
                self.feed_batches += 1
            if output or restocked or expired:
                self._notify(True)
            return output

    def _trip(self, trip_id):
        row = self.db.execute("SELECT * FROM trips WHERE id=?", (trip_id,)).fetchone()
        if not row:
            raise ValueError("Trip not found")
        return dict(json.loads(row["payload"]), status=row["status"])

    def start_trip(self, vehicle_id, order_ids, scenario=None, agent=False, enabled_only=False):
        scenario = scenario or {}
        if (
            not isinstance(order_ids, list)
            or not 1 <= len(order_ids) <= 8
            or len(set(order_ids)) != len(order_ids)
        ):
            raise ValueError("Select a vehicle and 1–8 unique orders")
        with self.lock:
            vehicle = self.vehicle(vehicle_id)
            if not vehicle.get("driver"):
                raise ValueError("Assign a driver before dispatch")
            if any(t["vehicle_id"] == vehicle_id for t in self.trip_plans()):
                raise ValueError("This vehicle already has an active trip")
            by_id = {o["id"]: o for o in self.orders("available")}
            if any(i not in by_id for i in order_ids):
                raise ValueError("An order was already claimed. Refresh the recommendations.")
            seq = [by_id[i] for i in order_ids]
            if enabled_only and any(not self.source_enabled[o["source"]] for o in seq):
                raise ValueError("The operator paused this source")
            config = {"traffic": self.traffic} | {
                k: scenario[k]
                for k in ("price", "return_base", "toll_factor", "border_factor", "traffic")
                if k in scenario
            }
            route = evaluate(vehicle, seq, **config)
            if not route:
                raise ValueError(
                    "The requested trip is not feasible for this vehicle or its time windows"
                )
            if route["useful_pct"] < scenario.get("min_useful", 0) or (
                scenario.get("require_backhaul") and not route["paid_return"]
            ):
                raise ValueError(
                    "The trip does not meet the selected return or useful-distance constraints"
                )
            trip = dict(
                id="TRIP-" + uuid4().hex[:16],
                vehicle_id=vehicle_id,
                started=time.time(),
                route=route,
                orders=seq,
                scenario=config,
                agent=agent,
                speed=self.speed if agent else self.manual_speed,
                vehicle=vehicle,
                driver=vehicle["driver"],
                model=4,
                reports=[],
                constraints={
                    key: scenario.get(key, default)
                    for key, default in (("min_useful", 0), ("require_backhaul", False))
                },
            )
            with self.db:
                self.db.execute(
                    "INSERT INTO trips(id,payload) VALUES (?,?)", (trip["id"], json.dumps(trip))
                )
                self.db.executemany(
                    "UPDATE orders SET status='reserved' WHERE id=?", [(i,) for i in order_ids]
                )
            self._notify(True)
            return trip

    def append_order(self, trip_id, order_id):
        with self.lock:
            trip = self._trip(trip_id)
            if trip["status"] != "active":
                raise ValueError("The trip has finished")
            if len(trip["orders"]) >= 8:
                raise ValueError("Maximum 8 orders per trip")
            order = next(
                (o for o in self.orders("available") if o["id"] == order_id),
                None,
            )
            if not order:
                raise ValueError("This order is no longer available")
            elapsed = (time.time() - trip["started"]) * trip["speed"]
            last_delivery = max(
                e["end"] for e in trip["route"]["events"] if e["type"] == "delivered"
            )
            if elapsed >= last_delivery:
                raise ValueError(
                    "The vehicle is on its final return. Add this order after the trip finishes."
                )
            if trip.get("model") != 4:
                raise ValueError(
                    "This trip uses an earlier road snapshot. Its booked route is locked."
                )
            vehicle = trip["vehicle"]
            route = evaluate(vehicle, trip["orders"] + [order], **trip["scenario"])
            if not route:
                raise ValueError(
                    "This addition exceeds capacity, fuel range or the delivery deadline"
                )
            for report in trip.get("reports", []):
                route = apply_report(route, report)
            if not self.meets_deadlines(route, trip["orders"] + [order]):
                raise ValueError("The traffic delay leaves insufficient time for this order")
            constraints = trip.get("constraints", {})
            if route["useful_pct"] < constraints.get("min_useful", 0) or (
                constraints.get("require_backhaul") and not route["paid_return"]
            ):
                raise ValueError(
                    "This addition would violate the trip's useful-distance or paid-return rule"
                )
            # Appending preserves every existing pickup/delivery; only the final return can change.
            trip["orders"].append(order)
            trip["route"] = route
            with self.db:
                self.db.execute(
                    "UPDATE trips SET payload=? WHERE id=?", (json.dumps(trip), trip_id)
                )
                self.db.execute("UPDATE orders SET status='reserved' WHERE id=?", (order_id,))
            self._notify(True)
            return trip

    def trip_plans(self):
        with self.lock:
            return [
                dict(json.loads(r["payload"]), status=r["status"])
                for r in self.db.execute("SELECT * FROM trips WHERE status='active'")
            ]

    @staticmethod
    def meets_deadlines(route, orders):
        by_id = {o["id"]: o for o in orders}
        return all(
            e["end"] <= by_id[e["id"]]["due"] for e in route["events"] if e["type"] == "delivered"
        ) and all(
            e["end"] <= by_id[e["for_order"]]["late"]
            for e in route["events"]
            if e["type"] == "pickup"
        )

    @staticmethod
    def position(trip):
        elapsed = max(0, (time.time() - trip["started"]) * trip["speed"])
        route = trip["route"]
        vehicle = trip.get("vehicle") or next(
            v for v in SIMULATION_VEHICLES if v["id"] == trip["vehicle_id"]
        )
        city, loc, driven = vehicle["base"], CITIES[vehicle["base"]], 0
        current, phase, next_city = None, "Handling", city
        road_speed = 0
        for event in (e for e in route["events"] if "km" in e):
            if elapsed >= event["end"]:
                driven += event["km"]
                city = next_city = event["to"]
                loc = location(event["from"], city, 1)
                continue
            if elapsed < event["start"]:
                next_city = event["to"]
                break
            progress = 0
            phase = "Rest / border"
            for movement in event["movements"]:
                if elapsed >= movement["end"]:
                    progress = movement["p1"]
                elif elapsed >= movement["start"]:
                    p = (elapsed - movement["start"]) / (movement["end"] - movement["start"])
                    progress = movement["p0"] + p * (movement["p1"] - movement["p0"])
                    phase = "Driving empty" if event["type"] == "empty" else "On delivery"
                    road_speed = (
                        event["km"]
                        * (movement["p1"] - movement["p0"])
                        / (movement["end"] - movement["start"])
                    )
                    break
                else:
                    break
            loc = location(event["from"], event["to"], progress)
            driven += event["km"] * progress
            current, next_city = event, event["to"]
            break
        completed = [
            e["id"] for e in route["events"] if e["type"] == "delivered" and e["end"] <= elapsed
        ]
        active_incident = max(
            (
                e
                for e in route["events"]
                if e["type"] == "incident" and e["start"] <= elapsed < e["end"]
            ),
            key=lambda e: e.get("reported", False),
            default=None,
        )
        if active_incident:
            phase = active_incident["kind"]
        return dict(
            id=trip["id"],
            vehicle_id=trip["vehicle_id"],
            vehicle_name=vehicle["name"],
            plate=vehicle.get("plate"),
            agent=trip["agent"],
            lat=loc["lat"],
            lon=loc["lon"],
            elapsed=min(elapsed, route["hours"]),
            remaining=max(0, route["hours"] - elapsed),
            progress=min(100, 100 * driven / max(route["km"], 1)),
            driven=round(driven, 1),
            phase=phase if elapsed < route["hours"] else "Completed",
            next_city=next_city,
            from_city=current["from"] if current else city,
            leg_progress=round(100 * progress) if current else None,
            road_speed_kmh=0 if active_incident else round(road_speed),
            completed=completed,
            orders=route["orders"],
            current_order=current.get("order_id") if current else None,
            hours=route["hours"],
            profit=route["profit"],
            speed=trip["speed"],
            incident=active_incident,
        )

    def settle(self):
        with self.lock:
            changed = False
            for trip in self.trip_plans():
                elapsed = (time.time() - trip["started"]) * trip["speed"]
                orders = {o["id"]: o for o in trip["orders"]}
                for event in trip["route"]["events"]:
                    if event["type"] == "delivered" and event["end"] <= elapsed:
                        order = orders[event["id"]]
                        driver = trip.get("driver") or FLEET[trip["vehicle_id"]]["driver"]
                        cursor = self.db.execute(
                            """INSERT OR IGNORE INTO payments
                            (order_id,trip_id,vehicle_id,amount,currency,original_amount,paid_at,driver_id)
                            VALUES (?,?,?,?,?,?,?,?)""",
                            (
                                order["id"],
                                trip["id"],
                                trip["vehicle_id"],
                                order["revenue"],
                                order["currency"],
                                order["amount"],
                                utc_now(),
                                driver,
                            ),
                        )
                        if cursor.rowcount:
                            self.db.execute(
                                "UPDATE orders SET status='completed' WHERE id=?", (order["id"],)
                            )
                            changed = True
                if elapsed >= trip["route"]["hours"]:
                    self.db.execute("UPDATE trips SET status='completed' WHERE id=?", (trip["id"],))
                    changed = True
            if changed:
                self.db.commit()
                self._notify(True)

    def ledger(self):
        with self.lock:
            rows = [
                dict(r)
                for r in self.db.execute("SELECT * FROM payments ORDER BY paid_at DESC LIMIT 10")
            ]
            sums = self.db.execute(
                "SELECT COALESCE(SUM(amount),0),COUNT(*) FROM payments"
            ).fetchone()
            by_vehicle = {
                r[0]: dict(revenue=round(r[1], 2), deliveries=r[2])
                for r in self.db.execute(
                    "SELECT vehicle_id,SUM(amount),COUNT(*) FROM payments GROUP BY vehicle_id"
                )
            }
            return dict(
                revenue=round(sums[0], 2),
                deliveries=sums[1],
                payments=rows,
                by_vehicle=by_vehicle,
                simulation=True,
                currency="EUR",
            )

    def driver_receipts(self, driver):
        with self.lock:
            amount, count = self.db.execute(
                "SELECT COALESCE(SUM(amount),0),COUNT(*) FROM payments WHERE driver_id=?", (driver,)
            ).fetchone()
            return dict(revenue=round(amount, 2), deliveries=count)

    def state(self):
        with self.lock:
            return dict(
                revision=self.revision,
                order_revision=self.order_revision,
                orders=self.orders(),
                vehicles=self.vehicles(),
                drivers=self.drivers(),
                sources=self.settings()["sources"],
                settings=self.settings(),
                trips=self.trip_plans(),
                positions=[self.position(t) for t in self.trip_plans()],
                ledger=self.ledger(),
            )

    def live_snapshot(self):
        with self.lock:
            return dict(
                revision=self.revision,
                order_revision=self.order_revision,
                settings=self.settings(),
                positions=[self.position(t) for t in self.trip_plans()],
                ledger=self.ledger(),
            )

    def dispatch(self):
        for vehicle in self.vehicles():
            with self.lock:
                if not self.agents_enabled:
                    return
                if not vehicle["automatic"] or not vehicle.get("driver"):
                    continue
                if any(t["vehicle_id"] == vehicle["id"] for t in self.trip_plans()):
                    continue
                now = time.time()
                orders = [
                    o
                    for o in self.orders("available")
                    if self.source_enabled[o["source"]]
                    and (
                        not submitted_order(o)
                        or now - datetime.fromisoformat(o["created_at"]).timestamp()
                        >= HUMAN_CLAIM_SECONDS
                    )
                ]
                dedicated = [
                    o
                    for o in orders
                    if o.get("offered_vehicle") == vehicle["id"] and fits(vehicle, o)
                ]
                if dedicated:
                    orders = dedicated
                elif vehicle["kg"] >= 12000 and any(o.get("market") == "longhaul" for o in orders):
                    orders = [
                        o for o in orders if o.get("market") == "longhaul" or submitted_order(o)
                    ]
                # A driver agent claims orders atomically; another vehicle cannot claim them again.
                result = optimize(orders, vehicles=[vehicle], traffic=self.traffic)[vehicle["id"]]
                route = result["routes"][0] if result["routes"] else None
                if not route:
                    singles = [
                        r
                        for o in orders
                        if (r := evaluate(vehicle, [o], traffic=self.traffic)) and r["profit"] > 0
                    ]
                    route = max(singles, key=lambda r: r["profit"], default=None)
                if route and route["profit"] > 0:
                    self.start_trip(vehicle["id"], route["orders"], agent=True)

    def run(self):
        while not self.stop_event.wait(0.5):
            self.settle()
            if time.time() >= self.next_batch:
                self.next_batch = time.time() + 5
                if self.feed_enabled:
                    self.generate()
                if self.agents_enabled:
                    self.dispatch()

    def start(self):
        self.worker = threading.Thread(target=self.run, name="cargoflow-simulation", daemon=True)
        self.worker.start()

    def close(self):
        self.stop_event.set()
        if self.worker and self.worker is not threading.current_thread():
            self.worker.join()
