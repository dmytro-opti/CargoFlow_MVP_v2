"""Regression cases for shared dispatch, real road geometry and the three role workflows."""

import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from engine import evaluate, network
from fleet import fits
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
        self.assertIn("TRUCK", glass["vehicles"])
        self.assertNotIn("TRUCK", q["vehicles"])
        with self.assertRaises(ValueError):
            self.store.save_vehicle("SHUTTLE", {"seats": 9})
        with self.assertRaises(ValueError):
            self.store.save_vehicle("SHUTTLE", {"goods": ["glass"]})
        trip = self.store.start_trip("SHUTTLE", ["ST-104"])
        self.store.save_vehicle("SHUTTLE", {"seats": 2})
        self.assertEqual(self.store._trip(trip["id"])["vehicle"]["seats"], 8)
        self.assertNotIn("SHUTTLE", quote(self.store, TRANSFER)["vehicles"])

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
