"""Role isolation, ownership upgrades and private driver actions on the hosted HTTP entry point."""

import base64
import http.client
import json
import secrets
import threading
import time
import unittest
from http.cookies import SimpleCookie
from unittest.mock import patch

from accounts import SESSION_SECONDS
from hosted import HostedHandler
from server import Server
from store import Store
from workspaces import book, prepare_demo, quote

TRANSFER = dict(a="VinnytsiaStation", b="Stryzhavka", kind="passenger", passengers=2)


class AccountTests(unittest.TestCase):
    def setUp(self):
        self.store = Store(":memory:")
        prepare_demo(self.store)
        self.server = Server(("127.0.0.1", 0), self.store, "hosted", handler=HostedHandler)
        password = secrets.token_urlsafe(24)
        self.server.staff_token = b"Basic " + base64.b64encode(("dispatch:" + password).encode())
        self.operator = {"Authorization": self.server.staff_token.decode()}
        self.worker = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.05}
        )
        self.worker.start()
        self.form = dict(email="User@example.test", password=secrets.token_urlsafe(24), name="Alex")

    def tearDown(self):
        self.server.shutdown()
        self.worker.join()
        self.server.server_close()
        self.store.db.close()

    def request(self, path, data=None, headers=None, status=200):
        conn = http.client.HTTPConnection(*self.server.server_address)
        try:
            conn.request(
                "GET" if data is None else "POST",
                path,
                None if data is None else json.dumps(data),
                {"Content-Type": "application/json"} | (headers or {}),
            )
            response = conn.getresponse()
            body = response.read()
            self.assertEqual(response.status, status, (path, body[:160]))
            return json.loads(body) if body else {}, response.getheaders()
        finally:
            conn.close()

    def register(self, role, changes=None, headers=None):
        data, response = self.request(
            f"/{role}/api/auth/register", self.form | (changes or {}), headers, status=201
        )
        all_cookies = SimpleCookie()
        for key, value in response:
            if key.lower() == "set-cookie":
                all_cookies.load(value)
        morsel = all_cookies["cf_" + role]
        self.assertEqual(morsel["path"], "/" + role + "/")
        self.assertTrue(morsel["httponly"])
        return data["account"], {"Cookie": morsel.key + "=" + morsel.value}

    def test_passwordless_presentation_and_staff_access(self):
        self.server.presentation = True
        context, _ = self.request("/operator/api/context")
        self.assertTrue(context["presentation"])
        self.request("/operator/api/bootstrap")
        self.request("/operator/api/optimize", {"vehicle_ids": ["VAN"], "order_ids": []})
        self.request("/operator/?staff=1", status=401)
        self.request("/operator/api/settings", {"agents": False}, status=401)
        self.assertTrue(self.store.agents_enabled)
        self.request("/operator/api/fleet/invite", {"driver": "nataliia"}, status=401)
        staff, _ = self.request("/operator/api/context", headers=self.operator)
        self.assertFalse(staff["presentation"])
        self.request("/operator/api/settings", {"agents": False}, self.operator)
        self.assertFalse(self.store.agents_enabled)
        self.request("/client/api/client", status=401)
        self.request("/driver/api/driver", status=401)
        self.server.staff_token = b""
        self.request("/operator/api/settings", {"agents": True}, status=403)

    def test_role_credentials_rotation_and_driver_binding(self):
        self.request("/operator/api/state", status=401)
        self.request("/driver/api/driver", headers=self.operator, status=401)
        self.request("/client/api/client", status=401)
        client, client_cookie = self.register("client")
        self.request("/driver/api/auth/login", self.form, status=401)
        driver, driver_cookie = self.register("driver", {"password": secrets.token_urlsafe(24)})
        self.assertNotEqual(client["subject"], driver["subject"])
        self.request("/driver/api/driver", headers=client_cookie, status=401)
        self.request("/client/api/client", headers=driver_cookie, status=401)
        self.request("/driver/api/driver?driver=nataliia", headers=driver_cookie, status=403)
        self.request(
            "/driver/api/driver/start",
            {"driver": "nataliia", "order_ids": ["ST-104"]},
            driver_cookie,
            status=403,
        )
        self.request(
            "/driver/api/driver/vehicle", {"vehicle_id": "SHUTTLE"}, driver_cookie, status=403
        )
        self.request(
            "/driver/api/registrations",
            {"driver": {"name": "Different"}, "request_id": "idempotent"},
            driver_cookie,
            status=400,
        )
        self.request(
            "/driver/api/auth/logout",
            {},
            driver_cookie | {"Origin": "https://other.example"},
            status=403,
        )
        self.request("/driver/api/auth/logout", {}, driver_cookie)
        self.request("/driver/api/driver", headers=driver_cookie, status=401)
        self.request("/client/api/client", headers=client_cookie)
        with patch("time.time", return_value=time.time() + SESSION_SECONDS + 1):
            self.request("/client/api/client", headers=client_cookie, status=401)

    def test_invites_are_single_use_specific_and_expire(self):
        def invite():
            return self.request(
                "/operator/api/fleet/invite", {"driver": "nataliia"}, self.operator, 201
            )[0]["code"]

        expired = invite()
        with patch("time.time", return_value=time.time() + 86401):
            self.request("/driver/api/auth/register", self.form | {"invite": expired}, status=400)
        first = invite()
        second = invite()
        self.request("/driver/api/auth/register", self.form | {"invite": first}, status=400)
        user, cookie = self.register("driver", {"invite": second})
        self.assertEqual(user["subject"], "nataliia")
        state = self.request("/driver/api/driver?offers=0", headers=cookie)[0]
        self.assertEqual(state["vehicle"]["id"], "SHUTTLE")
        self.assertEqual(list(state["drivers"]), ["nataliia"])
        self.request(
            "/driver/api/auth/register",
            self.form | {"email": "another@example.test", "invite": second},
            status=400,
        )
        self.request(
            "/operator/api/fleet/invite", {"driver": "nataliia"}, self.operator, status=400
        )
        self.request("/driver/api/driver/start", {"order_ids": ["ST-104"]}, cookie, status=201)

    def test_bookings_follow_account_and_legacy_cookie_moves_only_its_own(self):
        legacy = secrets.token_urlsafe(27)
        fare = quote(self.store, TRANSFER)["order"]["amount"]
        data = TRANSFER | dict(accepted_amount=fare, request_id="same-reference")
        old = book(self.store, legacy, data)["id"]
        book(self.store, secrets.token_urlsafe(27), data)
        user, cookie = self.register("client")
        current = self.request("/client/api/client/book", data | {"owner": legacy}, cookie, 201)[0][
            "id"
        ]
        _, headers = self.request(
            "/client/api/auth/login",
            self.form | {"email": " user@EXAMPLE.test "},
            {"Cookie": "cf_bookings=" + legacy},
        )
        self.assertTrue(
            any("cf_bookings=;" in value and "Max-Age=0" in value for _, value in headers)
        )
        ids = {
            x["order"]["id"]
            for x in self.request("/client/api/client", headers=cookie)[0]["bookings"]
        }
        self.assertEqual(ids, {current, old})
        self.assertEqual(
            self.request("/client/api/client/book", data, cookie, 201)[0]["id"], current
        )
        _, other = self.register(
            "client", {"email": "another@example.test"}, {"Cookie": "cf_bookings=" + legacy}
        )
        self.assertEqual(self.request("/client/api/client", headers=other)[0]["bookings"], [])
        row = self.store.db.execute(
            "SELECT verifier,salt FROM accounts WHERE subject=?", (user["subject"],)
        ).fetchone()
        self.assertEqual((len(row["verifier"]), len(row["salt"])), (32, 16))
