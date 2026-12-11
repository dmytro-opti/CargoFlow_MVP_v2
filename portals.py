"""Serve the operator, driver and client from one simulation and SQLite connection."""

import argparse
import logging
import signal
import threading
from contextlib import ExitStack
from pathlib import Path

from server import Server
from store import Store
from workspaces import prepare_demo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--operator-port", "--port", type=int, default=8000)
    parser.add_argument("--driver-port", type=int, default=8001)
    parser.add_argument("--client-port", type=int, default=8002)
    parser.add_argument("--db", default=str(Path(__file__).with_name("cargoflow.sqlite3")))
    parser.add_argument("--no-agents", action="store_true")
    parser.add_argument("--no-feed", action="store_true")
    args = parser.parse_args()
    ports = {r: getattr(args, r + "_port") for r in ("operator", "driver", "client")}
    logging.basicConfig(level=logging.INFO)
    store = Store(args.db)
    stop = threading.Event()
    with ExitStack() as stack:
        stack.callback(store.db.close)
        servers = [
            stack.enter_context(Server(("127.0.0.1", p), store, r, ports)) for r, p in ports.items()
        ]
        for server in servers:
            ports[server.role] = server.server_port
        prepare_demo(store)
        store.settle()
        store.feed_enabled = not args.no_feed
        store.agents_enabled = not args.no_agents
        if store.agents_enabled:
            store.dispatch()
        store.start()
        stack.callback(store.close)
        for server in servers:
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
            print(f"{server.role}  http://localhost:{server.server_port}", flush=True)
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: stop.set())
        stop.wait()


if __name__ == "__main__":
    main()
