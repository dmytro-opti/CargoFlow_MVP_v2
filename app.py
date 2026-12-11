"""CargoFlow entry point; the optimizer API remains importable for integrations."""
from engine import CITIES, G, LINKS, RAW, VEHICLES, duration, evaluate, network, optimize, parse, path
from server import Handler, Server
from portals import main

if __name__ == "__main__":
    main()
