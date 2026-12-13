"""Regression cases for shared dispatch, real road geometry and the three role workflows."""

import json
import sqlite3
import time
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from engine import evaluate, network, shortest_distance
from fleet import fits
from freight import presentation_case
from geography import ATLAS, ROADS, location
from intake import extract
from store import Store
from workspaces import (
    EXAMPLES,
    accept_stop,
    book,
    client_state,
    driver_state,
    prepare_demo,
    quote,
    report_incident,
    worked_example,
)

TRANSFER = dict(
    a="VinnytsiaStation", b="Stryzhavka", kind="passenger", passengers=4, currency="PLN"
)


class PortalTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        prepare_demo(self.store)

    def tearDown(self):
        self.store.close()
        self.store.db.close()

    def book_transfer(self, owner="customer"):
        q = quote(self.store, TRANSFER)
        data = TRANSFER | dict(accepted_amount=q["order"]["amount"], request_id="transfer-001")
        return book(self.store, owner, data)["id"], data

    def test_sixteen_distinct_vehicles_with_fifteen_committed_tracks(self):
        before = len(self.store.orders())
        prepare_demo(self.store)
        self.store.dispatch()
        vehicles = self.store.vehicles()
        for key in ("driver", "id", "name", "plate"):
            self.assertEqual(len({v[key] for v in vehicles}), 16, key)
        self.assertEqual(len(self.store.orders()), before)
        trips = self.store.trip_plans()
        self.assertEqual(len(trips), 15)
        self.assertTrue(all(any(e.get("movements") for e in t["route"]["events"]) for t in trips))
        assigned = [o["id"] for t in trips for o in t["orders"]]
        self.assertEqual(len(assigned), len(set(assigned)))
        self.assertFalse(driver_state(self.store, "nataliia", False)["trip"])

    def test_equipment_seats_and_frozen_trip_specification(self):
        q = quote(self.store, TRANSFER)
        self.assertIn("SHUTTLE", q["vehicles"])
        glass = quote(self.store, dict(a="Yakushyntsi", b="Lityn", goods="glass", kg=280, m3=3))
        self.assertNotIn("SHUTTLE", glass["vehicles"])
        self.assertIn("VAN", glass["vehicles"])
        self.assertNotIn("TRUCK", glass["vehicles"])
        self.assertNotIn("TRUCK", q["vehicles"])
        with self.assertRaises(ValueError):
            self.store.save_vehicle("SHUTTLE", {"seats": 9})

        with self.assertRaises(ValueError):
            self.store.save_vehicle("SHUTTLE", {"goods": ["glass"]})
        trip = self.store.start_trip("SHUTTLE", ["ST-104"])
        self.store.save_vehicle("SHUTTLE", {"seats": 2})
        self.assertEqual(self.store._trip(trip["id"])["vehicle"]["seats"], 8)
        self.assertNotIn("SHUTTLE", quote(self.store, TRANSFER)["vehicles"])

    def test_longhaul_loads_cover_real_road_distances_and_refill_after_dispatch(self):
        def available():
            return [o for o in self.store.orders("available") if o.get("market") == "longhaul"]

        pool = available()
        self.assertEqual(len(pool), 150)
        self.assertEqual(len({(o["a"], o["b"]) for o in pool}), 150)
        tractors = [self.store.vehicle(i) for i in ("SEMI", "SCANIA")]
        for o in pool:
            self.assertTrue(18000 <= o["kg"] <= 20000)
            self.assertTrue(400 <= o["loaded_km"] <= 1200)
            self.assertEqual(o["loaded_km"], shortest_distance(o["a"], o["b"])[0])
            self.assertTrue(all(fits(v, o) for v in tractors))
        self.store.dispatch()
        heavy_trips = [t for t in self.store.trip_plans() if t["vehicle_id"] in ("SEMI", "SCANIA")]
        self.assertEqual(len(heavy_trips), 2)
        claimed = [o["id"] for t in heavy_trips for o in t["orders"]]
        self.assertEqual(len(claimed), len(set(claimed)))
        self.assertTrue(all(o["market"] == "longhaul" for t in heavy_trips for o in t["orders"]))
        self.assertEqual(len(available()), 150 - len(claimed))
        self.store.generate()
        self.assertEqual(len(available()), 150)
        self.assertTrue(
            all(o["status"] == "reserved" for o in self.store.orders() if o["id"] in claimed)
        )
        self.book_transfer()

    def test_dedicated_cargo_uses_weight_or_volume_across_quote_plan_and_dispatch(self):
        cargo = dict(a="Vinnytsia", b="Yakushyntsi", goods="general", currency="EUR")
        for kg, volume in [(10, 0.1), (550, 5)]:
            q = quote(self.store, cargo | dict(kg=kg, m3=volume))
            self.assertTrue(q["vehicles"])
            self.assertNotIn("SEMI", q["vehicles"])
            self.assertNotIn("SCANIA", q["vehicles"])
            order = dict(q["order"], id=f"SMALL-{kg}")
            self.store.add(order)
            self.assertIsNone(evaluate(self.store.vehicle("SEMI"), [order]))
            with self.assertRaisesRegex(ValueError, "not feasible"):
                self.store.start_trip("SEMI", [order["id"]])
            board = driver_state(self.store, "maksym", booking_search=order["id"])["bookings"]
            self.assertEqual(board["items"][0]["reason"], "underfilled")
        for kg, volume in [(550, 74), (19000, 70)]:
            self.assertIn("SEMI", quote(self.store, cargo | dict(kg=kg, m3=volume))["vehicles"])

    def test_presentation_compares_the_same_freight_with_actual_engine_costs(self):
        fleet = presentation_case("SEMI", 1.6, "typical")["fleet"]
        self.assertEqual({v["id"] for v in fleet}, {v["id"] for v in self.store.vehicles()})
        self.assertEqual(
            {v["group"] for v in fleet},
            {"courier", "van", "rigid", "semi", "passenger"},
        )
        for v in fleet:
            case = presentation_case(v["id"], 1.6, "typical")
            self.assertEqual(len(case["loads"]), 2)
            self.assertGreater(case["paired"]["revenue"], case["empty"]["revenue"])
        self.assertEqual(presentation_case("CAR", 1.6, "typical")["loads"][0]["kg"], 10)
        self.assertEqual(
            presentation_case("SHUTTLE", 1.6, "typical")["loads"][0]["kind"],
            "passenger",
        )
        for vehicle in ("SEMI", "SCANIA"):
            typical = presentation_case(vehicle, 1.6, "typical")
            empty, paired = typical["empty"], typical["paired"]
            self.assertGreater(empty["empty_km"], 400)
            self.assertEqual(paired["empty_km"], 0)
            self.assertGreater(paired["profit"], empty["profit"])
            self.assertAlmostEqual(
                paired["revenue"] - sum(paired["costs"].values()),
                paired["profit"],
                delta=0.03,
            )
            higher = presentation_case(vehicle, 2.0, "typical")["paired"]
            self.assertEqual(paired["revenue"], higher["revenue"])
            self.assertLess(higher["profit"], paired["profit"])
            self.assertGreater(
                presentation_case(vehicle, 1.6, "busy")["paired"]["hours"],
                paired["hours"],
            )

    def test_operator_and_client_board_filters_before_pagination(self):
        store = self.store
        client, _ = self.book_transfer()
        fare = quote(store, TRANSFER)["order"]
        for i in range(9):
            store.add(dict(fare, id=f"ACCEPT-{i}", revenue=1000 - i * 10), "dispatch")
        heavy = dict(
            id="LIFT-ONLY",
            a="Yakushyntsi",
            b="Lityn",
            goods="glass",
            kg=700,
            m3=2,
            lift_load_kg=700,
            revenue=2000,
            late=96,
            due=160,
        )
        store.add(heavy, "text")

        def page(selection="all", number=0, search=""):
            return driver_state(
                store,
                "nataliia",
                booking_search=search,
                booking_page=number,
                booking_filter=selection,
            )["bookings"]

        first = page("eligible")
        self.assertTrue(first["has_more"])
        combined = first["items"] + page("eligible", 1)["items"]
        self.assertEqual(
            [x["order"]["id"] for x in combined], [f"ACCEPT-{i}" for i in range(9)] + [client]
        )
        grey = page("ineligible")["items"]
        self.assertEqual(
            [(x["order"]["id"], x["reason"]) for x in grey], [("LIFT-ONLY", "equipment")]
        )
        self.assertFalse(page("eligible", search="LIFT")["items"])
        store.configure({"sources": {"dispatch": False}})
        self.assertEqual(page("ineligible", search="accept-0")["items"][0]["reason"], "paused")
        with self.assertRaisesRegex(ValueError, "paused"):
            store.start_trip("SHUTTLE", ["ACCEPT-0"], enabled_only=True)
        self.assertTrue(all(o["id"] != client for t in store.trip_plans() for o in t["orders"]))
        store.start_trip("SHUTTLE", [client])
        self.assertEqual(page("assigned")["items"][0]["order"]["id"], client)

    def test_numeric_reference_from_an_older_operator_import_is_actionable(self):
        order = self.store.add(dict(quote(self.store, TRANSFER)["order"], id=12345), "manual")
        self.assertEqual(order["id"], "12345")
        with self.store.db:
            self.store.db.execute(
                "UPDATE orders SET payload=json_set(payload,'$.id',12345) WHERE id='12345'"
            )
        page = driver_state(self.store, "nataliia", booking_search="234")["bookings"]
        self.assertEqual(page["items"][0]["order"]["id"], "12345")
        self.assertEqual(page["items"][0]["action"], "start")
        self.store.start_trip("SHUTTLE", ["12345"], enabled_only=True)

    def test_paid_return_compares_round_trips_and_net_profit(self):
        example = worked_example(self.store)
        r, pair = example["route"], example["return_example"]
        value = pair["comparison"]
        self.assertAlmostEqual(
            value["extra_profit"], pair["route"]["profit"] - r["profit"], places=2
        )
        self.assertAlmostEqual(
            value["empty_saved"], r["empty_km"] - pair["route"]["empty_km"], places=2
        )
        self.assertGreater(value["extra_profit"], 0)
        self.assertGreater(value["empty_saved"], 0)
        self.store.dispatch()
        offers = driver_state(self.store, "nataliia")["offers"]
        self.assertEqual(
            [o["profit"] for o in offers], sorted([o["profit"] for o in offers], reverse=True)
        )
        offer = next(o for o in offers if o.get("backhaul"))
        self.assertGreater(offer["backhaul"]["empty_saved"], 0)
        taken = self.store.start_trip("SHUTTLE", offer["order_ids"], enabled_only=True)
        self.assertEqual([o["id"] for o in taken["orders"]], offer["order_ids"])

    def test_automatic_dispatch_holds_new_submissions_for_people(self):
        store = self.store
        # Isolate a single compatible vehicle and an operator-submitted job.
        for v in store.vehicles():
            store.save_vehicle(v["id"], {"automatic": v["id"] == "SHUTTLE"})
        store.configure(
            {"sources": {source: source == "manual" for source in store.source_enabled}}
        )
        fare = quote(store, TRANSFER)["order"]
        store.add(dict(fare, id="HUMAN-FIRST", revenue=1000))
        store.dispatch()
        self.assertFalse(store.trip_plans())
        with patch("time.time", return_value=time.time() + 91):
            store.dispatch()
        self.assertEqual(store.trip_plans()[0]["route"]["orders"], ["HUMAN-FIRST"])

    def test_existing_trip_keeps_position_after_the_slower_clock_upgrade(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "old.sqlite3"
            old = Store(path)
            prepare_demo(old)
            trip = old.start_trip("SHUTTLE", ["ST-104"])
            now = time.time()
            event = next(e for e in trip["route"]["events"] if e.get("movements"))
            motion = event["movements"][0]
            elapsed = (motion["start"] + motion["end"]) / 2
            trip.update(speed=0.05, started=now - elapsed / 0.05)
            with old.db:
                old.db.execute("DELETE FROM demo_versions WHERE version='trip-pace-2'")
                old.db.execute(
                    "UPDATE trips SET payload=? WHERE id=?", (json.dumps(trip), trip["id"])
                )
            old.db.close()
            with patch("time.time", return_value=now):
                current = Store(path)
                updated = current._trip(trip["id"])
                for key in ("lat", "lon", "elapsed"):
                    self.assertAlmostEqual(
                        current.position(trip)[key], current.position(updated)[key], places=6
                    )
                self.assertAlmostEqual(updated["speed"], 1 / 30)
                current.db.close()
                reopened = Store(path)
                self.assertEqual(reopened._trip(trip["id"])["started"], updated["started"])
                reopened.db.close()

    def test_directional_road_and_published_stops(self):
        node = ATLAS["places"]["VinnytsiaStation"]
        self.assertEqual(node["url"], "https://www.openstreetmap.org/way/35150650")
        out = ROADS["VinnytsiaStation|Stryzhavka"]
        back = ROADS["Stryzhavka|VinnytsiaStation"]
        self.assertGreater(len(out["geometry"]), 8)
        self.assertNotEqual(out["km"], back["km"])
        directions = network()["directions"]
        self.assertEqual(len(directions), 90)
        self.assertEqual(directions["VinnytsiaStation|Stryzhavka"]["km"], out["km"])
        self.assertAlmostEqual(quote(self.store, TRANSFER)["km"], out["km"], 2)
        p = location("VinnytsiaStation", "Stryzhavka", 1)
        self.assertEqual([p["lat"], p["lon"]], out["geometry"][-1])

    def test_along_route_stop_follows_committed_leg_and_rechecks_capacity(self):
        self.store.dispatch()
        i, _ = self.book_transfer()
        t = self.store.start_trip("SHUTTLE", [i])
        leg = next(e for e in t["route"]["events"] if e.get("order_id") == i)
        motion = leg["movements"][0]
        now = t["started"] + (motion["start"] + motion["end"]) / 2 / t["speed"]
        with patch("time.time", return_value=now):
            offers = driver_state(self.store, "nataliia")["offers"]
            offer = next(r for r in offers if r["order"]["id"] == "ST-105")
            self.assertEqual(offer["km"], 0)
            self.assertGreater(offer["profit"], 0)
            pos = self.store.position(t)
            accept_stop(self.store, "nataliia", t["id"], "ST-105", offer["slot"])
            new = self.store._trip(t["id"])
            self.assertEqual(new["route"]["orders"], [i, "ST-105"])
            self.assertEqual(
                (self.store.position(new)["lat"], self.store.position(new)["lon"]),
                (pos["lat"], pos["lon"]),
            )
            with self.assertRaises(ValueError):
                accept_stop(self.store, "nataliia", t["id"], "ST-105", offer["slot"])
            with self.assertRaises(ValueError):
                accept_stop(self.store, "nataliia", t["id"], "GL-207", 1)

    def test_delay_holds_position_and_updates_client_arrival_and_cost(self):
        i, _ = self.book_transfer()
        t = self.store.start_trip("SHUTTLE", [i])
        moving = next(e for e in t["route"]["events"] if e.get("order_id") == i)["movements"][0]
        now = t["started"] + (moving["start"] + moving["end"]) / 2 / t["speed"]
        with patch("time.time", return_value=now):
            eta = client_state(self.store, "customer")["bookings"][0]["remaining"]
            report = report_incident(self.store, t["id"], "roadworks", 18, "nataliia")
            new = self.store._trip(t["id"])
            self.assertAlmostEqual(
                client_state(self.store, "customer")["bookings"][0]["remaining"], eta + 0.3
            )
            self.assertAlmostEqual(new["route"]["profit"], t["route"]["profit"] - 3.6)
            with self.assertRaises(ValueError):
                report_incident(self.store, t["id"], "rain", 5, "nataliia")
        with patch("time.time", return_value=now + 0.2 / t["speed"]):
            p = self.store.position(new)
            self.assertEqual(p["phase"], "roadworks")
            self.assertAlmostEqual(p["lat"], report["lat"])
            self.assertAlmostEqual(p["lon"], report["lon"])

    def test_booking_retries_ledger_and_driver_identity(self):
        i, data = self.book_transfer()
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertTrue(
                all(
                    x["id"] == i
                    for x in pool.map(lambda _: book(self.store, "customer", data), range(2))
                )
            )
        self.assertFalse(client_state(self.store, "other")["bookings"])
        t = self.store.start_trip("SHUTTLE", [i])
        self.assertFalse(client_state(self.store, "customer")["bookings"][0]["paid_at"])
        with self.assertRaises(ValueError):
            self.store.assign_vehicle("nataliia", "CAR")
        with patch(
            "time.time", return_value=t["started"] + (t["route"]["hours"] + 0.1) / t["speed"]
        ):
            self.store.settle()
            self.store.settle()
        receipt = client_state(self.store, "customer")["bookings"][0]
        self.assertEqual(receipt["status"], "completed")
        self.assertTrue(receipt["paid_at"] and receipt["legs"])
        self.store.assign_vehicle("nataliia", "CAR")
        self.assertEqual(driver_state(self.store, "nataliia", False)["received"]["deliveries"], 1)
        self.assertEqual(self.store.ledger()["deliveries"], 1)
        self.assertEqual(receipt["order"]["amount"], data["accepted_amount"])
        self.assertEqual(self.store.ledger()["payments"][0]["currency"], "PLN")

    def test_partner_feed_serves_active_agent_fleet(self):
        self.store.dispatch()
        batch = self.store.generate()
        self.assertIn(len(batch), (2, 3))
        targeted = [o for o in batch if o.get("offered_vehicle")]
        self.assertTrue(targeted)
        for o in targeted:
            vehicle = self.store.vehicle(o["offered_vehicle"])
            self.assertTrue(fits(vehicle, o))
            self.assertTrue(vehicle["automatic"])
            self.assertEqual(o["source"], "partners")

    def test_booking_list_survives_ranking_pagination_claim_and_delivery(self):
        refs = [self.book_transfer(f"client-{i}")[0] for i in range(8)]
        first = driver_state(self.store, "nataliia")
        second = driver_state(self.store, "nataliia", booking_page=1)
        self.assertTrue(first["bookings"]["has_more"])
        listed = first["bookings"]["items"] + second["bookings"]["items"]
        self.assertEqual([x["order"]["id"] for x in listed], refs[::-1])
        self.assertTrue(all(x["action"] == "start" for x in listed))

        export = next(x for x in EXAMPLES if x["id"] == "krakow")
        q = quote(self.store, export)
        ref = book(
            self.store,
            "sender",
            export | dict(accepted_amount=q["order"]["amount"], request_id="export-0001"),
        )["id"]

        def find(driver):
            return driver_state(self.store, driver, booking_search=ref.lower())["bookings"][
                "items"
            ][0]

        self.assertTrue(any(o["id"] == ref for o in self.store.state()["orders"]))
        self.assertEqual(find("nataliia")["action"], "start")
        self.assertLess(find("nataliia")["profit"], 0)
        self.assertEqual(find("andrii")["order"]["currency"], "PLN")
        self.assertEqual(find("roman")["reason"], "equipment")
        self.assertNotIn("action", find("roman"))
        trip = self.store.start_trip("SHUTTLE", [ref])
        claimed = find("andrii")
        self.assertEqual((claimed["status"], claimed["driver"]), ("reserved", "nataliia"))
        self.assertNotIn("action", claimed)
        with self.assertRaisesRegex(ValueError, "already claimed"):
            self.store.start_trip("TRUCK", [ref])
        self.assertEqual(client_state(self.store, "sender")["bookings"][0]["status"], "reserved")
        with patch(
            "time.time", return_value=trip["started"] + (trip["route"]["hours"] + 1) / trip["speed"]
        ):
            self.store.settle()
        delivered = find("nataliia")
        self.assertEqual((delivered["status"], delivered["driver"]), ("completed", "nataliia"))

    def test_busy_driver_can_add_a_client_stop_beyond_the_shortlist(self):
        trip = self.store.start_trip("SHUTTLE", [self.book_transfer()[0]])
        reverse = TRANSFER | dict(a="Stryzhavka", b="VinnytsiaStation")
        fare = quote(self.store, reverse)["order"]["amount"]
        refs = {
            book(
                self.store, str(i), reverse | dict(accepted_amount=fare, request_id="return-0001")
            )["id"]
            for i in range(7)
        }
        movement = next(e for e in trip["route"]["events"] if e.get("order_id"))
        now = trip["started"] + (movement["start"] + movement["end"]) / 2 / trip["speed"]
        with patch("time.time", return_value=now):
            state = driver_state(self.store, "nataliia")
            ref = next(iter(refs - {r["order"]["id"] for r in state["offers"]}))
            item = driver_state(self.store, "nataliia", booking_search=ref)["bookings"]["items"][0]
            self.assertEqual(item["action"], "add")
            accept_stop(self.store, "nataliia", trip["id"], ref, item["slot"])
            self.assertIn(ref, [o["id"] for o in self.store._trip(trip["id"])["orders"]])

    def test_default_tracks_and_feed_include_europe_with_ukraine_first(self):
        self.store.dispatch()
        truck = next(t for t in self.store.trip_plans() if t["vehicle_id"] == "TRUCK")
        self.assertEqual(
            [(o["a"], o["b"]) for o in truck["orders"]], [("Lviv", "Krakow"), ("Krakow", "Lviv")]
        )
        for i in range(7):
            if i == 3:
                self.store.configure({"agents": False, "sources": {"partners": False}})
            batch = self.store.generate()
            self.assertTrue(all(ATLAS["places"][o["a"]]["country"] == "UA" for o in batch))
            self.assertEqual(
                sum(ATLAS["places"][o["b"]]["country"] != "UA" for o in batch), int(i % 3 == 0)
            )

    def test_real_route_example_traffic_and_financial_identity(self):
        example = worked_example(self.store)
        r = example["route"]
        self.assertAlmostEqual(r["profit"], r["revenue"] - sum(r["costs"].values()), delta=0.03)
        clear = evaluate(example["vehicle"], [example["order"]], traffic="clear")
        self.assertGreater(r["hours"], clear["hours"])
        self.assertGreater(clear["profit"], r["profit"])
        self.assertEqual(
            extract("Вінницький вокзал → Стрижавка, 4 пасажири, 3250 грн.")["order"]["passengers"],
            4,
        )


class EarlierDatabaseTests(unittest.TestCase):
    def test_existing_receipts_keep_value_and_driver_after_upgrade(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "legacy.sqlite3"
            with sqlite3.connect(path) as old:
                old.execute(
                    "CREATE TABLE payments (order_id TEXT PRIMARY KEY,trip_id TEXT,vehicle_id TEXT,amount REAL,currency TEXT,original_amount REAL,paid_at TEXT)"
                )
                old.execute(
                    "INSERT INTO payments VALUES ('old','trip-old','VAN',110,'PLN',465,'2026-10-01')"
                )
            store = Store(path)
            try:
                prepare_demo(store)
                self.assertEqual(
                    store.driver_receipts("oleksandr"), dict(revenue=110, deliveries=1)
                )
                self.assertEqual(store.ledger()["payments"][0]["original_amount"], 465)
            finally:
                store.db.close()


if __name__ == "__main__":
    unittest.main()
