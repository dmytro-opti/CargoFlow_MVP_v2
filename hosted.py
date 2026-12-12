"""One public Render listener with three role mounts and one persistent simulation."""

import base64
import hmac
import os
import signal
import threading
from contextlib import ExitStack
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from server import Handler, Server
from store import Store
from workspaces import prepare_demo

ROLES = ("operator", "driver", "client")


class HostedHandler(Handler):
    def parse_request(self):
        if not super().parse_request():
            return False
        url = urlsplit(self.path)
        prefix, separator, rest = url.path.lstrip("/").partition("/")
        self.request_role = prefix if prefix in ROLES else "client"
        if url.path == "/" or (prefix in ROLES and not separator):
            self.send_response(308)
            self.send_header(
                "Location", urlunsplit(("", "", "/" + self.request_role + "/", url.query, ""))
            )
            self.send_header("Content-Length", "0")
            self.end_headers()
            return False
        if url.path == "/healthz":
            with self.server.store.lock:
                self.server.store.db.execute("SELECT 1").fetchone()
            healthy = bool(self.server.store.worker and self.server.store.worker.is_alive())
            self.send_json({"status": "ok" if healthy else "starting"}, 200 if healthy else 503)
            return False
        if prefix in ROLES:
            if prefix == "operator" and self.server.staff_token:
                supplied = self.headers.get("Authorization", "").encode()
                if not hmac.compare_digest(supplied, self.server.staff_token):
                    self.send_response(401)
                    self.send_header(
                        "WWW-Authenticate", 'Basic realm="CargoFlow staff", charset="UTF-8"'
                    )
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Content-Length", "0")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.close_connection = True
                    return False
            self.path = urlunsplit(("", "", "/" + rest, url.query, ""))
        return True


def main():
    directory = Path(os.environ.get("CARGOFLOW_DB", "cargoflow.sqlite3")).expanduser()
    directory.parent.mkdir(parents=True, exist_ok=True)
    port = int(os.environ.get("PORT", "10000"))
    stop = threading.Event()
    with ExitStack() as stack:
        store = Store(directory)
        stack.callback(store.db.close)
        server = stack.enter_context(
            Server(
                (os.environ.get("CARGOFLOW_HOST", "0.0.0.0"), port),
                store,
                "hosted",
                handler=HostedHandler,
            )
        )
        password = os.environ.get("CARGOFLOW_STAFF_PASSWORD", "")
        server.staff_token = (
            b"Basic " + base64.b64encode(("dispatch:" + password).encode()) if password else b""
        )
        server.secure_cookie = os.environ.get("RENDER", "").lower() == "true" or bool(
            os.environ.get("RAILWAY_ENVIRONMENT_ID")
        )
        prepare_demo(store)
        store.settle()
        store.dispatch()
        store.start()
        stack.callback(store.close)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: stop.set())
        threading.Thread(target=server.serve_forever, daemon=True).start()
        stack.callback(server.shutdown)
        print(
            f"CargoFlow HTTP port {server.server_port} · /operator/ · /driver/ · /client/",
            flush=True,
        )
        stop.wait()


if __name__ == "__main__":
    main()
