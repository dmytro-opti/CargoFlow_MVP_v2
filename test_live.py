"""Behavioral tests for dispatch, settlements, currency intake and the web API."""

import json
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from currencies import snapshot, to_eur
from engine import CITIES, duration, parse
from intake import extract
from server import Server, scenario_from
from store import Store


class DispatchTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")

    def tearDown(self):
        self.store.close()
        self.store.db.close()

    def test_hours_are_base_sixty_when_displayed(self):
        self.assertEqual(duration(46.65), "46 h 39 min")
        self.assertEqual(duration(1.9999), "2 h 00 min")
        self.assertEqual(duration(.25), "0 h 15 min")

    def test_currency_normalization(self):
        for code, rate in snapshot()["rates"].items():
            self.assertAlmostEqual(to_eur(rate * 100, code), 100)
            o = parse(f"FX | Kyiv -> Lviv | {rate * 100:.9f} {code} | 800 kg | 8 m3 | 0-30 h | due 40 h")
            self.assertAlmostEqual(o["revenue"], 100, places=6)

    def test_bilingual_free_text_intake(self):
        ukrainian = extract("Київ → Львів, 800 кг, 8 м³, 42000 грн. Забрати за 6 год, доставити за 24 год")
        self.assertFalse(ukrainian["missing"])
        self.assertEqual((ukrainian["order"]["a"], ukrainian["order"]["b"]), ("Kyiv", "Lviv"))
        self.assertEqual(ukrainian["order"]["due"], 24)
        english = extract("Warsaw to Lviv. 1,200 kg, 10 m3, 5,200 PLN. Pickup within 12 h, delivery 48 h")
        self.assertEqual(english["order"]["amount"], 5200)
        self.assertEqual(english["order"]["kg"], 1200)
        self.assertEqual(english["order"]["currency"], "PLN")
        missing = extract("Need a truck from Kyiv to Lviv")
        self.assertIn("amount", missing["missing"])
        self.assertIn("kg", missing["missing"])

    def test_agents_reserve_distinct_domestic_and_international_jobs(self):
        self.store.agents_enabled = True
        self.store.dispatch()
        trips = self.store.trip_plans()
        self.assertGreaterEqual(len(trips), 4)
        self.assertEqual(len({t["vehicle_id"] for t in trips}), len(trips))
        claimed = [o["id"] for t in trips for o in t["orders"]]
        self.assertEqual(len(claimed), len(set(claimed)))
        countries = [(CITIES[o["a"]]["country"], CITIES[o["b"]]["country"]) for t in trips for o in t["orders"]]
        self.assertIn(("UA", "UA"), countries)
        self.assertTrue(any(origin == "UA" and destination != "UA" for origin, destination in countries))

    def test_concurrent_claim_is_atomic(self):
        def claim(vehicle):
            try:
                return self.store.start_trip(vehicle, ["UA1"])
            except ValueError:
                return None
        with ThreadPoolExecutor(max_workers=2) as pool:
            claims = list(pool.map(claim, ["VAN", "TRUCK"]))
        self.assertEqual(sum(bool(c) for c in claims), 1)

    def test_payment_only_after_delivery_and_exactly_once(self):
        trip = self.store.start_trip("VAN", ["UA1", "UA2", "UA3"])
        first = next(e for e in trip["route"]["events"] if e["type"] == "delivered")
        self._advance(trip, first["end"] - .1)
        self.store.settle()
        self.assertEqual(self.store.ledger()["revenue"], 0)
        self._advance(trip, first["end"] + .1)
        self.store.settle()
        self.assertEqual(self.store.ledger()["deliveries"], 1)
        self.assertAlmostEqual(self.store.ledger()["revenue"], trip["orders"][0]["revenue"], places=2)
        self.store.settle()
        self.assertEqual(self.store.ledger()["deliveries"], 1)
        self._advance(trip, trip["route"]["hours"] + .1)
        self.store.settle()
        self.assertEqual(self.store.ledger()["deliveries"], 3)
        self.assertAlmostEqual(self.store.ledger()["revenue"], sum(o["revenue"] for o in trip["orders"]), places=2)
        self.assertFalse(self.store.trip_plans())

    def _advance(self, trip, hours):
        trip["started"] = time.time() - hours / trip["speed"]
        self.store.db.execute("UPDATE trips SET payload=? WHERE id=?", (json.dumps(trip), trip["id"]))
        self.store.db.commit()

    def test_add_order_during_trip_preserves_committed_deliveries(self):
        trip = self.store.start_trip("VAN", ["UA1", "UA2"])
        prior = [e for e in trip["route"]["events"] if e.get("order_id") or e["type"] == "delivered"]
        updated = self.store.append_order(trip["id"], "UA3")
        after = [e for e in updated["route"]["events"] if e.get("order_id") in ("UA1", "UA2") or e.get("id") in ("UA1", "UA2")]
        self.assertEqual(prior, after)
        self.assertEqual(updated["route"]["orders"], ["UA1", "UA2", "UA3"])

    def test_tracking_stays_still_during_rest(self):
        trip = self.store.start_trip("VAN", ["UA1", "UA2", "UA3"])
        sleep = next(e for e in trip["route"]["events"] if e["type"] == "sleep")
        self._advance(trip, sleep["start"] + 1)
        a = self.store.position(trip)
        self._advance(trip, sleep["start"] + 2)
        b = self.store.position(trip)
        self.assertEqual((a["lat"], a["lon"]), (b["lat"], b["lon"]))

    def test_in_trip_addition_keeps_original_planning_rules(self):
        trip = self.store.start_trip("VAN", ["UA1", "UA2", "UA3"], {"require_backhaul": True})
        order = parse("EXTRA | Kyiv -> Zhytomyr | 10000 UAH | 600 kg | 6 m3 | 0-100 h | due 180 h")
        self.store.add(order)
        with self.assertRaisesRegex(ValueError, "paid-return"):
            self.store.append_order(trip["id"], "EXTRA")

    def test_generated_pool_is_bounded(self):
        for _ in range(25):
            batch = self.store.generate()
            self.assertIn(len(batch), (2, 3))
        self.assertLessEqual(len([o for o in self.store.orders() if o["status"] == "available"]), 52)

    def test_invalid_scenarios_are_rejected(self):
        for data in ({"price": float("nan")}, {"border_factor": -1}, {"return_base": "false"}, {"price": 0}):
            with self.assertRaises((ValueError, TypeError)):
                scenario_from(data)


class WebAPITests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = Store(":memory:")
        cls.server = Server(("127.0.0.1", 0), cls.store)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.store.close()
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()
        cls.store.db.close()

    def request(self, path, data=None, method=None):
        request = Request(self.url + path, data=json.dumps(data).encode() if data is not None else None,
                          headers={"Content-Type": "application/json"}, method=method)
        return urlopen(request, timeout=10)

    def test_spa_and_bootstrap(self):
        with self.request("/") as r:
            self.assertIn("CargoFlow — Logistics in motion", r.read().decode())
        with self.request("/api/bootstrap") as r:
            data = json.load(r)
        self.assertEqual(len(data["vehicles"]), 16)
        self.assertIn("MDL", data["currencies"]["rates"])
        self.assertIn("Vinnytsia", data["network"]["cities"])

    def test_optimize_and_intake_endpoints(self):
        with self.request("/api/optimize", {"order_ids": ["UA1", "UA2", "UA3"]}) as r:
            self.assertTrue(json.load(r)["VAN"]["routes"])
        with self.request("/api/parse", {"text": "Odesa to Chisinau, 800 kg, 8 m3, 14000 MDL"}) as r:
            self.assertEqual(json.load(r)["order"]["currency"], "MDL")

    def test_stream_is_real_sse(self):
        with self.request("/api/events") as r:
            self.assertEqual(r.headers.get_content_type(), "text/event-stream")
            self.assertEqual(r.readline().decode().strip(), "event: telemetry")
            data = json.loads(r.readline().decode()[6:])
            self.assertIn("positions", data)
            self.assertIn("ledger", data)

    def test_private_files_cannot_be_downloaded(self):
        for endpoint in ("/app.py", "/cargoflow.sqlite3", "/static/%2e%2e/app.py"):
            with self.assertRaises(HTTPError) as error:
                self.request(endpoint)
            self.assertEqual(error.exception.code, 404)
        with self.assertRaises(HTTPError) as error:
            self.request("/app.py", method="HEAD")
        self.assertEqual(error.exception.code, 404)

    def test_bad_json_gets_a_usable_error(self):
        request = Request(self.url + "/api/optimize", data=b'{', headers={"Content-Type": "application/json"})
        with self.assertRaises(HTTPError) as error:
            urlopen(request)
        self.assertEqual(error.exception.code, 400)
        self.assertIn("error", json.load(error.exception))


if __name__ == "__main__":
    unittest.main(verbosity=2)
