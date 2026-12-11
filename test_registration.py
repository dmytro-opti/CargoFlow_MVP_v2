"""Driver registrations and equipment constraints persist across all three portals."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from engine import evaluate, network
from fleet import fits
from intake import extract
from store import Store
from workspaces import book, driver_state, prepare_demo, quote


class RegistrationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / "registrations.sqlite3"
        self.store = Store(self.path)
        prepare_demo(self.store)
        self.spec = dict(
            type="van",
            name="Iveco demo",
            base="VinnytsiaStation",
            plate="АВ 8613 КТ",
            kg=1600,
            m3=14,
            goods=["general", "glass"],
            seats=0,
            tail_lift_kg=650,
            pallet_jack=True,
        )
        self.pair = dict(
            request_id="r-pair",
            driver=dict(name="Олена Поліщук", name_en="Olena Polishchuk"),
            vehicle=self.spec,
        )
        self.cargo = dict(
            kind="cargo",
            goods="glass",
            a="VinnytsiaStation",
            b="Stryzhavka",
            kg=700,
            m3=2,
            lift_load_kg=600,
            needs_pallet_jack=True,
            currency="UAH",
        )

    def tearDown(self):
        self.store.close()
        self.store.db.close()
        self.temp.cleanup()

    def test_pair_is_atomic_and_idempotent_including_normalized_plates(self):
        with ThreadPoolExecutor(2) as pool:
            result = list(pool.map(self.store.register, [self.pair, self.pair]))
        self.assertEqual(result[0], result[1])
        self.assertEqual(len(self.store.vehicles()), 17)
        self.assertEqual(len(self.store.drivers()), 17)
        with self.assertRaisesRegex(ValueError, "plate"):
            self.store.register(
                self.pair | dict(request_id="r-other", vehicle=self.spec | dict(plate="AB-8613-KT"))
            )
        self.assertEqual(len(self.store.drivers()), 17)
        with self.assertRaises(ValueError):
            self.store.register(self.pair | dict(driver={"name": "different"}))

    def test_separate_registrations_can_be_assigned_and_survive_restart(self):
        d = self.store.register({"request_id": "r-driver", "driver": {"name": "Driver"}})[
            "driver_id"
        ]
        v = self.store.register({"request_id": "r-vehicle", "vehicle": self.spec})["vehicle_id"]
        self.assertIsNone(driver_state(self.store, d)["vehicle"])
        self.assertIsNone(self.store.vehicle(v)["driver"])
        self.assertNotIn(v, quote(self.store, self.cargo)["vehicles"])
        with self.assertRaisesRegex(ValueError, "unassigned"):
            self.store.assign_vehicle(d, "TRUCK")
        self.store.assign_vehicle(d, v)
        self.store.db.close()
        self.store = Store(self.path)
        prepare_demo(self.store)
        self.assertEqual(driver_state(self.store, d)["vehicle"]["id"], v)
        self.assertIn(v, quote(self.store, self.cargo)["vehicles"])

    def test_lift_capacity_and_pallet_truck_gate_new_and_in_progress_jobs(self):
        result = self.store.register(self.pair)
        v = self.store.vehicle(result["vehicle_id"])
        q = quote(self.store, self.cargo)
        self.assertIn(v["id"], q["vehicles"])
        self.assertNotIn(v["id"], quote(self.store, self.cargo | {"lift_load_kg": 670})["vehicles"])
        self.assertFalse(fits(v | {"pallet_jack": False}, q["order"]))
        with self.assertRaisesRegex(ValueError, "heaviest"):
            quote(self.store, self.cargo | {"lift_load_kg": 800})
        i = book(
            self.store,
            "owner",
            self.cargo | dict(request_id="booking-fleet-1", accepted_amount=q["order"]["amount"]),
        )["id"]
        t = self.store.start_trip(v["id"], [i])
        self.store.save_vehicle(v["id"], dict(tail_lift_kg=250, pallet_jack=False))
        self.assertEqual(self.store._trip(t["id"])["vehicle"]["tail_lift_kg"], 650)
        self.assertNotIn(v["id"], quote(self.store, self.cargo)["vehicles"])
        self.assertGreater(evaluate(v, [q["order"]])["km"], 0)
        self.assertEqual(len(network(v["id"], vehicle=v)["edges"]), 45)

    def test_free_text_equipment_extraction_and_input_validation(self):
        msg = extract(
            "Київ → Львів, скло 700 кг, 2 м³, 42000 грн. Гідроборт 450 кг, потрібна рокла."
        )
        self.assertEqual(msg["order"]["lift_load_kg"], 450)
        self.assertTrue(msg["order"]["needs_pallet_jack"])
        for bad in (
            {"tail_lift_kg": -1},
            {"kg": float("inf")},
            {"seats": 3.5},
            {"goods": ["unknown"]},
            {"plate": "."},
        ):
            with self.assertRaises(ValueError):
                self.store.register(self.pair | {"vehicle": self.spec | bad})
        self.assertEqual(len(self.store.drivers()), 16)


if __name__ == "__main__":
    unittest.main()
