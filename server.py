"""CargoFlow local web API and SPA server. Python 3.10+, no pip packages."""

import json
import logging
import math
import threading
from collections import OrderedDict
from http.cookies import CookieError, SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from accounts import AccessError, ROLES, SESSION_SECONDS
import currencies
from engine import network, optimize, parse
from freight import presentation_case
from geography import ATLAS, TRAFFIC_LEVELS
from intake import extract
import workspaces

ROOT = Path(__file__).parent
LOG = logging.getLogger("cargoflow")


def scenario_from(data):
    settings = data.get("scenario", data)
    if not isinstance(settings, dict):
        raise ValueError("Scenario must be a JSON object")
    result = {}
    for key, default in (
        ("price", 1.6),
        ("toll_factor", 1),
        ("border_factor", 1),
        ("min_useful", 0),
    ):
        value = float(settings.get(key, default))
        if not math.isfinite(value) or value < 0 or value > 100 or (key == "price" and value == 0):
            raise ValueError(f"Invalid scenario value: {key}")
        result[key] = value
    result["price"] = currencies.to_eur(result["price"], settings.get("fuel_currency", "EUR"))
    for key, default in (("return_base", True), ("require_backhaul", False)):
        value = settings.get(key, default)
        if not isinstance(value, bool):
            raise ValueError(f"{key} must be a boolean")
        result[key] = value
    if "traffic" in settings:
        if settings["traffic"] not in TRAFFIC_LEVELS:
            raise ValueError("Unknown traffic scenario")
        result["traffic"] = settings["traffic"]
    return result


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, store, role="operator", ports=None, handler=None):
        self.store = store
        self.role = role
        self.ports = ports or {"operator": address[1], "driver": 8001, "client": 8002}
        self.cache = OrderedDict()
        self.cache_lock = threading.Lock()
        super().__init__(address, handler or Handler)

    def recommendations(self, orders, scenario, vehicle_ids=None):
        vehicles = self.store.vehicles()
        if vehicle_ids is not None:
            if (
                not isinstance(vehicle_ids, list)
                or not vehicle_ids
                or any(v not in {x["id"] for x in vehicles} for v in vehicle_ids)
            ):
                raise ValueError("Choose a vehicle from the fleet")
            vehicles = [v for v in vehicles if v["id"] in vehicle_ids]
        scenario = {"traffic": self.store.traffic} | scenario
        key = json.dumps([orders, scenario, vehicles], sort_keys=True)
        with self.cache_lock:
            if key in self.cache:
                return self.cache[key]
        result = optimize(orders, vehicles=vehicles, **scenario)
        with self.cache_lock:
            self.cache[key] = result
            while len(self.cache) > 12:
                self.cache.popitem(last=False)
        return result


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    @property
    def workspace(self):
        return getattr(self, "request_role", self.server.role)

    def send_json(self, value, status=200):
        body = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for cookie in getattr(self, "pending_cookies", ()):
            self.send_header("Set-Cookie", cookie)
        self.pending_cookies = []
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def public_file(self):
        endpoint = unquote(urlparse(self.path).path)
        role_dir = ROOT / self.workspace
        if endpoint in ("/", "/index.html"):
            return role_dir / "index.html"
        if endpoint in ("/technical", "/technical/"):
            return ROOT / "technical/index.html"
        if endpoint in ("/presentation", "/presentation/"):
            return ROOT / "presentation/index.html"
        for prefix, root in (
            ("/static/", ROOT / "static"),
            ("/app/", role_dir),
            ("/technical/", ROOT / "technical"),
            ("/presentation/", ROOT / "presentation"),
        ):
            if endpoint.startswith(prefix):
                candidate = (root / endpoint[len(prefix) :]).resolve()
                if candidate.is_relative_to(root.resolve()) and candidate.is_file():
                    return candidate
        return None

    def translate_path(self, path):
        return str(self.public_file() or ROOT / "__not_public__")

    def send_head(self):
        if not self.public_file():
            self.send_error(404)
            return None
        return super().send_head()

    def cookie(self, name):
        try:
            morsel = SimpleCookie(self.headers.get("Cookie", "")).get(name)
        except CookieError:
            return ""
        return morsel.value if morsel else ""

    def session_cookie(self, name, value, age, path):
        secure = "; Secure" if getattr(self.server, "secure_cookie", False) else ""
        return f"{name}={value}; Path={path}; HttpOnly; SameSite=Lax; Max-Age={age}{secure}"

    def account(self, required=True):
        role = self.workspace
        user = self.server.store.accounts.identify(role, self.cookie("cf_" + role))
        if required and not user:
            raise AccessError("Sign in to this workspace")
        return user

    def auth_action(self, action, data):
        role = self.workspace
        accounts = self.server.store.accounts
        name = "cf_" + role
        path = "/" + role + "/" if self.server.role == "hosted" else "/"
        if action == "logout":
            accounts.logout(role, self.cookie(name))
            self.pending_cookies = [self.session_cookie(name, "", 0, path)]
            return self.send_json({"account": None})
        if action not in ("login", "register"):
            return self.send_json({"error": "Unknown account action"}, 404)
        legacy = self.cookie("cf_bookings") if role == "client" else None
        peer = self.client_address[0]
        if getattr(self.server, "secure_cookie", False):
            peer = self.headers.get("X-Forwarded-For", peer).split(",")[-1].strip()
        user, token = accounts.authenticate(role, data, action == "register", peer, legacy)
        self.pending_cookies = [self.session_cookie(name, token, SESSION_SECONDS, path)]
        if legacy:
            self.pending_cookies.append(self.session_cookie("cf_bookings", "", 0, "/"))
        return self.send_json({"account": user}, 201 if action == "register" else 200)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid Content-Length") from None
        if not 0 < length <= 131072:
            raise ValueError("JSON requests must contain 1–131,072 bytes")
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Use Content-Type: application/json")
        data = json.loads(self.rfile.read(length))
        if not isinstance(data, dict):
            raise ValueError("The request body must be a JSON object")
        return data

    def do_GET(self):
        url = urlparse(self.path)
        endpoint, query, store = url.path, parse_qs(url.query), self.server.store
        try:
            if endpoint == "/api/auth/session" and self.workspace in ROLES:
                return self.send_json({"account": self.account(required=False)})
            if endpoint == "/api/health":
                return self.send_json({"status": "ok", "role": self.workspace, "simulation": True})
            if endpoint == "/api/presentation":
                return self.send_json(
                    presentation_case(
                        query.get("vehicle", ["SEMI"])[0],
                        float(query.get("price", [1.6])[0]),
                        query.get("traffic", ["typical"])[0],
                    )
                )
            if endpoint == "/api/atlas":
                return self.send_json(ATLAS)
            if endpoint == "/api/context":
                return self.send_json(
                    dict(
                        role=self.workspace,
                        ports=self.server.ports,
                        drivers=store.drivers() if self.workspace == "operator" else {},
                        hosted=self.server.role == "hosted",
                        presentation=getattr(self.server, "presentation", False),
                        examples=workspaces.EXAMPLES,
                        fx=currencies.snapshot(),
                    )
                )
            if endpoint == "/api/method":
                return self.send_json(workspaces.worked_example(store))
            if endpoint == "/api/driver" and self.workspace == "driver":
                driver = self.account()["subject"]
                if query.get("driver", [driver])[0] != driver:
                    raise AccessError("This is another driver’s workspace", 403)
                return self.send_json(
                    workspaces.driver_state(
                        store,
                        driver,
                        query.get("offers", ["1"])[0] != "0",
                        query.get("booking", [""])[0],
                        int(query.get("booking_page", ["0"])[0]),
                        query.get("filter", ["all"])[0],
                    )
                )
            if endpoint == "/api/client" and self.workspace == "client":
                return self.send_json(workspaces.client_state(store, self.account()["subject"]))
            if self.workspace != "operator" and endpoint.startswith("/api/"):
                return self.send_json({"error": "Endpoint unavailable in this workspace"}, 404)
            if endpoint == "/api/bootstrap":
                return self.send_json(
                    dict(
                        store.state(),
                        currencies=currencies.snapshot(),
                        network=network(traffic=store.traffic),
                        vehicles=store.vehicles(),
                    )
                )
            if endpoint == "/api/state":
                return self.send_json(store.state())
            if endpoint == "/api/orders":
                return self.send_json(
                    {
                        "orders": store.orders(),
                        "sources": store.settings()["sources"],
                        "revision": store.order_revision,
                    }
                )
            if endpoint == "/api/sources":
                return self.send_json(store.settings()["sources"])
            if endpoint == "/api/vehicles":
                return self.send_json(store.vehicles())
            if endpoint == "/api/currencies":
                return self.send_json(currencies.snapshot())
            if endpoint == "/api/network":
                vehicle_id = query.get("vehicle", ["VAN"])[0]
                vehicle = store.vehicle(vehicle_id)
                settings = scenario_from(
                    {
                        k: query.get(k, [d])[0]
                        for k, d in (
                            ("price", 1.6),
                            ("toll_factor", 1),
                            ("border_factor", 1),
                        )
                    }
                )
                traffic = query.get("traffic", [store.traffic])[0]
                if traffic not in TRAFFIC_LEVELS:
                    raise ValueError("Unknown traffic scenario")
                return self.send_json(
                    network(
                        vehicle_id,
                        vehicle=vehicle,
                        traffic=traffic,
                        **{k: settings[k] for k in ("price", "toll_factor", "border_factor")},
                    )
                )
            if endpoint == "/api/trips":
                return self.send_json(
                    {
                        "trips": store.trip_plans(),
                        "positions": [store.position(t) for t in store.trip_plans()],
                    }
                )
            if endpoint == "/api/ledger":
                return self.send_json(store.ledger())
            if endpoint == "/api/events":
                return self.stream_events()
            if endpoint.startswith("/api/"):
                return self.send_json({"error": "Endpoint not found"}, 404)
            if self.public_file():
                return super().do_GET()
            return self.send_json({"error": "Not found"}, 404)
        except AccessError as error:
            self.send_json({"error": str(error)}, error.status)
        except (ValueError, KeyError, TypeError) as error:
            self.send_json({"error": str(error)}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_HEAD(self):
        if urlparse(self.path).path.startswith("/api/"):
            return self.send_json({"error": "Use GET for API endpoints"}, 405)
        return super().do_HEAD()

    def do_POST(self):
        endpoint, store = urlparse(self.path).path, self.server.store
        try:
            data = self.read_json()
            role = self.workspace
            origin = self.headers.get("Origin")
            if self.headers.get("Sec-Fetch-Site") == "cross-site" or (
                origin
                and urlparse(origin).netloc.casefold() != self.headers.get("Host", "").casefold()
            ):
                raise AccessError("Use this workspace to submit changes", 403)
            if role in ROLES and endpoint.startswith("/api/auth/"):
                return self.auth_action(endpoint.removeprefix("/api/auth/"), data)
            user = self.account() if role in ROLES else None
            if role == "client" and endpoint == "/api/client/quote":
                return self.send_json(workspaces.quote(store, data))
            if role == "client" and endpoint == "/api/client/book":
                return self.send_json(workspaces.book(store, user["subject"], data), 201)
            if role in ("driver", "operator") and endpoint == "/api/registrations":
                return self.send_json(
                    store.register(data, user["subject"] if role == "driver" else None), 201
                )
            if role == "driver" and endpoint.startswith("/api/driver/"):
                driver = user["subject"]
                if data.get("driver", driver) != driver:
                    raise AccessError("This is another driver’s workspace", 403)
                action = endpoint.split("/")[-1]
                with store.lock:
                    if action == "vehicle":
                        if store.vehicle(data.get("vehicle_id"))["driver"] not in (None, driver):
                            raise AccessError("Choose an unassigned vehicle", 403)
                        result = store.assign_vehicle(driver, data.get("vehicle_id"))
                    elif action == "start":
                        result = store.start_trip(
                            workspaces.driver_vehicle(store, driver)["id"],
                            data.get("order_ids"),
                            enabled_only=True,
                        )
                    elif action == "accept":
                        result = workspaces.accept_stop(
                            store,
                            driver,
                            data.get("trip_id"),
                            data.get("order_id"),
                            data.get("slot"),
                        )
                    elif action == "report":
                        result = workspaces.report_incident(
                            store,
                            data.get("trip_id"),
                            data.get("kind"),
                            data.get("minutes"),
                            driver,
                        )
                    else:
                        raise ValueError("Unknown driver action")
                return self.send_json(result, 201 if action == "start" else 200)
            if role != "operator":
                return self.send_json({"error": "Endpoint unavailable in this workspace"}, 404)
            if endpoint == "/api/fleet/invite":
                if getattr(self.server, "presentation", False):
                    return self.send_json(
                        {"error": "The presentation driver is already available"}, 404
                    )
                return self.send_json(store.accounts.issue_invite(data.get("driver")), 201)
            if endpoint == "/api/fleet/assignment":
                return self.send_json(
                    store.assign_vehicle(data.get("driver"), data.get("vehicle_id"))
                )
            if endpoint == "/api/fleet":
                return self.send_json(
                    store.save_vehicle(data.get("vehicle_id"), data.get("changes"))
                )
            if endpoint == "/api/incidents":
                return self.send_json(
                    workspaces.report_incident(
                        store, data.get("trip_id"), data.get("kind"), data.get("minutes")
                    )
                )
            if endpoint == "/api/optimize":
                scenario = scenario_from(data)
                if "text" in data:
                    if not isinstance(data["text"], str):
                        raise ValueError("Order text must be a string")
                    orders = [parse(line) for line in data["text"].splitlines() if line.strip()]
                else:
                    available = store.orders("available")
                    ids = data.get("order_ids")
                    if ids is not None and (
                        not isinstance(ids, list) or not all(isinstance(i, str) for i in ids)
                    ):
                        raise ValueError("order_ids must be an array of order ID strings")
                    orders = [o for o in available if ids is None or o["id"] in ids]
                return self.send_json(
                    self.server.recommendations(orders, scenario, data.get("vehicle_ids"))
                )
            if endpoint == "/api/parse":
                return self.send_json(extract(data.get("text")))
            if endpoint == "/api/orders":
                order = dict(data.get("order", data))
                if "amount" not in order:
                    raise ValueError("Provide the order amount and currency")
                order["revenue"] = currencies.to_eur(order["amount"], order.get("currency", "EUR"))
                return self.send_json(
                    store.add(order, data.get("source", "manual"), data.get("text", "")), 201
                )
            if endpoint == "/api/settings":
                return self.send_json(store.configure(data))
            if endpoint == "/api/currencies/refresh":
                try:
                    return self.send_json(currencies.refresh())
                except Exception as error:
                    LOG.warning("Currency refresh failed: %s", error)
                    return self.send_json(
                        dict(
                            currencies.snapshot(),
                            warning="Rate provider is unavailable. Showing the saved reference rates.",
                        )
                    )
            if endpoint == "/api/trips":
                return self.send_json(
                    store.start_trip(
                        data.get("vehicle_id"), data.get("order_ids"), scenario_from(data)
                    ),
                    201,
                )
            parts = endpoint.strip("/").split("/")
            if len(parts) == 4 and parts[:2] == ["api", "trips"] and parts[3] == "orders":
                return self.send_json(store.append_order(parts[2], data.get("order_id")))
            return self.send_json({"error": "Endpoint not found"}, 404)
        except AccessError as error:
            self.send_json({"error": str(error)}, error.status)
        except (ValueError, KeyError, TypeError, OverflowError) as error:
            self.send_json({"error": str(error) or "Invalid request"}, 400)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def stream_events(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self.close_connection = True
        try:
            while not self.server.store.stop_event.is_set():
                payload = json.dumps(self.server.store.live_snapshot(), separators=(",", ":"))
                self.wfile.write(("event: telemetry\ndata: " + payload + "\n\n").encode())
                self.wfile.flush()
                self.server.store.stop_event.wait(1)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass


if __name__ == "__main__":
    from portals import main

    main()
