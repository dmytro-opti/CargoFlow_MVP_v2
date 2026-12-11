# CargoFlow

CargoFlow is a Ukraine-first dispatch simulation for freight, passenger transfers and electrician visits. Three Ukrainian/English single-page applications share one SQLite database and one simulation clock. Each application has its own localhost address and source folder.

## Запуск · Run

Use Python 3.10 or later. The application uses the Python standard library, native browser modules and a locally bundled copy of Leaflet.

```sh
python3 app.py
```

| Workspace | Local address | What you can do |
| --- | --- | --- |
| Диспетчер · Operator | [localhost:8000](http://localhost:8000) | Inspect drivers, road costs and payments, configure equipment and dispatch orders |
| Водій · Driver | [localhost:8001](http://localhost:8001) | Select a demo driver and vehicle, accept a trip, add a profitable stop or report a delay |
| Клієнт · Client | [localhost:8002](http://localhost:8002) | Select real pickup and delivery points, review a fare and track a booking through payment |
| Методика · Calculation method | [localhost:8000/technical](http://localhost:8000/technical) | Inspect the optimizer, tariffs, constraints and a worked example calculated by the running engine |

Ukrainian is the initial language. Use the language selector or append `?lang=en` for English. The workspaces menu links the running ports. The methodology page is available on each port. Each workspace has its own **Довідка / Help** control in the navigation and a **Як користуватися / How to use this workspace** link in the footer.

```sh
# A second, isolated demonstration
python3 app.py --operator-port 8100 --driver-port 8101 --client-port 8102 --db /tmp/cargoflow-demo.sqlite3

# Start with both the five-second feed and autonomous dispatch paused
python3 app.py --no-feed --no-agents
```

All listeners bind to loopback. `--port` is an alias for `--operator-port`. Orders, driver assignments, vehicle configurations, active trips, delay reports and payments persist in `cargoflow.sqlite3`. On startup, the application adds missing demonstration data and settles deliveries due since the last run. Use a new database path for a fresh presentation. A browser cookie identifies the client's local booking history. The profiles are selectable demo identities.

## Демонстрація · Try a delivery

1. Open the operator view. A fresh simulation starts **15 driver agents on assigned trips**. The sixteenth vehicle is Nataliia Bondar's eight-passenger Ford Transit Kombi, held for manual dispatch. The fleet includes glass-equipped trucks, electronics vans, service vehicles and an 18-seat passenger bus. Expand the fleet to inspect all 16.
2. Open the client view and choose **Трансфер із вокзалу**. The example takes four passengers from Vinnytsia railway station to Stryzhavka. Select a payment currency, get a quote, confirm and copy the `CF-` booking number. Selecting a mapped stop also lets you set the pickup or destination. Other examples deliver glass from Yakushyntsi to Lityn and electronics from Vinnytsia to Yakushyntsi.
3. In the driver view, choose **Наталія Бондар**, find the reference in **Замовлення клієнтів / Client bookings** and press **Прийняти замовлення / Accept booking**. This list includes every confirmed booking, with reference search and pagination. A driver can accept a feasible individual booking even if its estimated profit is negative. Drivers on a trip can add a suitable stop. Other cards show an assignment, delivery status, or the reason the vehicle cannot take the job. The client sees the assigned driver, vehicle and map position.
4. On this route, return transfer **ST-105** can use the shuttle's existing road back to the station. The driver's offer shows additional profit, distance and time. Its availability depends on current reservations and how far the shuttle has traveled. Accept it before the return drive begins.
5. Under **Мій рейс → Затримка**, report a traffic jam or roadworks. The car holds its current position. The updated timeline changes the expected arrival and driver cost. Delivery triggers one simulated receipt per order, recorded in the original currency and in EUR. Both driver receipts and operator revenue update.
6. In the operator view, switch road labels between costs, distances, delays and borders. Select a road for its road number, streets, directional distance, OSRM time and cost components. Select a vehicle to highlight its loaded and empty segments.

For an international booking, choose **Львів → Краків** in the client form, review the PLN quote and confirm. In **Operator → Order exchange**, waiting and in-transit client bookings appear first. Search for the same `CF-` reference or filter by **Client bookings** and **International**. Use **Assign vehicle** to dispatch it. The exchange initially shows all regions and statuses, independently of the Ukraine-first map. Use the **Europe** map view to follow the whole route.

A fresh demo starts the Lviv truck on a paid round trip to Kraków. The first nonempty feed batch and every third batch after it contain one outbound order on a mapped road to Poland, Czechia, Hungary or Moldova. The other new jobs stay within Ukraine. Driver agents can accept profitable international trips. An existing database keeps its current bookings and trips and receives the new routes through the feed.

The manual shuttle advances three simulated minutes per real second. Autonomous trips advance fifteen. The operator receives telemetry each second through Server-Sent Events. Driver and client pages refresh automatically. New batches arrive every five seconds when the feed is enabled. Each batch contains two or three random orders while capacity permits. The partner source can direct some offers to available or returning vehicles with the right equipment. Cargo exchange, partner network and dispatch inbox feeds are independently switchable. Manual entry, client bookings and reviewed English/Ukrainian free text provide three additional intake paths.

## Register drivers, vehicles and loading equipment

In **Operator → Fleet → Registration** or **Driver → Registration**, choose **Driver and vehicle**, **Driver only**, or **Vehicle only**. A pair is assigned immediately. For a separate registration, open **Change vehicle** in the driver app to claim an unassigned vehicle, or use **Equipment → Assign driver** in the operator app. Registered vehicles begin under manual dispatch. The operator can enable agents for them. The 16 demonstration vehicles remain available.

Enter the model, number plate, base, payload, cargo volume, passenger seats and supported loads. The vehicle type supplies initial fuel, wear and toll assumptions. Tick **Гідроборт / Hydraulic tail lift** and enter its rated capacity. A pallet truck can be selected independently. Number plates are checked across the existing and registered fleets, including equivalent Cyrillic and Latin lettering.

For a freight booking, customers and operators can request a tail lift and enter the **heaviest individual item**. For example, a 750 kg lift can serve a 900 kg shipment whose heaviest piece is 500 kg. The vehicle must also carry the shipment’s total weight and volume. A 400 kg lift cannot serve the 500 kg piece. The glass-to-Lityn example includes a lift and a pallet truck. These constraints apply to quotes, recommendations, manual dispatch and in-trip additions.

## Deploy on Render

The root `render.yaml` Blueprint runs `hosted.py` as one Python web service in Frankfurt. It serves all three applications on Render's assigned `PORT`. A 1 GB persistent disk at `/var/data` holds SQLite and its journal. This configuration uses a **paid Starter service** because Render supplies persistent disks on paid services. [Render persistent disks](https://render.com/docs/disks) · [Web service port binding](https://render.com/docs/web-services#port-binding)

1. Put the project in a Git repository accessible to your Render account, including `render.yaml`, `data/`, `static/` and the role folders. The local database is excluded by `.gitignore`. The hosted service initializes its own demo on the mounted disk.
2. In Render, choose **New → Blueprint**, select that repository and branch, review the plan, and deploy. The manifest configures the native Python runtime, build command, health check, disk and a generated staff password. [Render Blueprints](https://render.com/docs/infrastructure-as-code) · [Blueprint specification](https://render.com/docs/blueprint-spec)
3. Open **/client/** on the assigned HTTPS domain. **/operator/** and **/driver/** use the username `dispatch` and the generated `CARGOFLOW_STAFF_PASSWORD` in the service's **Environment** settings. Share that credential with the demonstration team. The root redirects to the client app. **/technical** provides the formulas and **/healthz** checks database availability and the simulation worker.
4. Future deploys reuse the mounted database. Keep one service instance so all apps share one clock, dispatch engine and ledger. A clean deployment will contain 16 vehicles. Existing localhost registrations remain in the local database.

To rehearse the hosted routing and persistence locally, use a separate database path.

```sh
PORT=8105 CARGOFLOW_HOST=127.0.0.1 CARGOFLOW_DB=/tmp/cargoflow-hosted.sqlite3 python3 hosted.py
```

Open [the hosted-mode client](http://localhost:8105/client/), [operator](http://localhost:8105/operator/) or [driver](http://localhost:8105/driver/). Set `CARGOFLOW_STAFF_PASSWORD` in the environment to exercise the staff sign-in locally. Render supplies this secret through the Blueprint.

## Безкоштовний хостинг · Free hosting

Run one instance of `python3 hosted.py` for all three workspaces. Set a random `CARGOFLOW_STAFF_PASSWORD` in the host's secret settings or a private service environment file before sharing the HTTPS address. Judges can open `/client/` directly. The team signs in to `/operator/` and `/driver/` as `dispatch`. A healthy `/healthz` returns `{"status":"ok"}` once the database and simulation worker are ready.

### Oracle Cloud Always Free for unattended dispatch

1. Choose a European **home region** with free compute capacity, such as Frankfurt. Create an **Always Free eligible** Ubuntu `VM.Standard.A1.Flex` with **1 OCPU, 6 GB RAM and a 50 GB boot volume**. This configuration fits the ongoing free allowance. Signup requires card verification. Capacity varies, and Oracle can reclaim instances it classifies as idle over seven days. [Always Free compute and storage](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) · [Signup FAQ](https://www.oracle.com/cloud/free/faq/) · [OCI regions](https://docs.oracle.com/en-us/iaas/Content/General/Concepts/regions.htm)
2. Copy the application source to the VM. Run the hosted command from the project directory as a systemd service enabled at boot, with `CARGOFLOW_DB=/var/lib/cargoflow/cargoflow.sqlite3`, `CARGOFLOW_HOST=127.0.0.1` and `PORT=10000`. Give the service user write access to the database directory. The local boot volume keeps bookings and receipts across application restarts.
3. Point a DNS hostname at the VM. Allow inbound TCP ports 80 and 443 in the cloud network and host firewall. Configure Caddy for that hostname with `reverse_proxy 127.0.0.1:10000`, then open `/healthz` over HTTPS. The simulation runs between visits while the VM is up. [Caddy HTTPS setup](https://caddyserver.com/docs/automatic-https)

### Railway Free for a live judging session

1. Connect the project repository to one service using the default Railpack builder. In **Settings → Deploy**, set **Custom Start Command** to `python3 hosted.py` and **Healthcheck Path** to `/healthz`. [Railpack Python detection](https://railpack.com/languages/python) · [Railway start command](https://docs.railway.com/deployments/start-command)
2. Mount the service's **0.5 GB volume** at `/data`. Under **Variables**, set `CARGOFLOW_DB=/data/cargoflow.sqlite3`, a private `CARGOFLOW_STAFF_PASSWORD`, and **`PORT=8000`**. The hosted command binds to `0.0.0.0` by default. [Railway volumes](https://docs.railway.com/volumes) · [Healthcheck port](https://docs.railway.com/deployments/healthchecks)
3. In **Settings → Networking → Public networking**, generate a domain or edit the existing domain with the pencil icon. Set its **target port to 8000**. The target port tells Railway where to forward traffic, and the `PORT` variable tells CargoFlow where to listen. Apply the staged changes with **Deploy**. [Railway port troubleshooting](https://docs.railway.com/networking/troubleshooting/application-failed-to-respond)
4. Open **Deployments → latest deployment → Deploy Logs** and look for `CargoFlow HTTP port 8000`. Then open `/healthz` on the generated HTTPS domain and look for `{"status":"ok"}`. If the public URL returns 502, compare the port in the active deployment's log with the domain's target port. If the startup line is missing, check the first Python exception in those logs.

Railway Free requires no card and has a monthly usage allowance. The service can sleep after 5–10 minutes without outbound traffic. New orders pause during sleep and the mounted database survives. At the usage limit the service stops until the next billing cycle. For a rehearsal, make a client booking, redeploy with the volume attached, then open the client page in the same browser and check its booking number. [Railway Free plan and limits](https://docs.railway.com/pricing/free-plan)

## Roads, tariffs and simulation assumptions

- The road graph has **25 stops, including 18 in Ukraine**, and **45 corridors with 90 directed road records**. The router and the map use the same saved lengths and road shapes. The station-to-Stryzhavka record measures **11.242 km outbound**. The return direction has its own geometry and distance. Each stop links to its map source. [Vinnytsia railway station](https://www.openstreetmap.org/way/35150650) · [Stryzhavka](https://www.openstreetmap.org/relation/5257894)
- The online basemap shows OpenStreetMap tiles with attribution. A bundled vector extract covers the Vinnytsia–Stryzhavka and Yakushyntsi–Lityn demo area with local streets, railways, water and settlement names. The national and European corridor overlays, driver tracks, pricing and dispatch also work offline. Routes use the OSRM driving profile. Vehicle-specific access restrictions and contemporary road conditions are outside this model. [OpenStreetMap and ODbL](https://www.openstreetmap.org/copyright) · [OSRM route service](https://project-osrm.org/docs/v5.24.0/api/#route-service) · [OpenStreetMap France regional extracts](https://download.openstreetmap.fr/extracts/europe/ukraine/)
- Customers can book general cargo, glass, electronics, passenger transfers or electrician visits. Vehicle checks enforce the installed fittings, mass, volume, seats and service skill. An active trip keeps its departure configuration. Drivers can exchange idle vehicles, and operators can set seats up to each vehicle's demonstrated maximum.
- The optimizer converts each order to EUR when it enters the exchange. Display and intake support **UAH, EUR, PLN, MDL and USD**. The initial NBU snapshot is dated 11 December 2026. A refresh retains the last usable rates if the provider is unavailable. Decimal hours stay numeric in the API and display as hours and minutes, so `46.65` hours displays as `46 h 39 min`. [National Bank of Ukraine exchange rates](https://bank.gov.ua/ua/markets/exchangerates)
- Estimated profit equals order revenue less fuel, wear, driver time, tolls, border fees and handling. Per-vehicle recommendations try feasible two- and three-order sequences, with exhaustive search up to 16 compatible orders and a width-32 beam for larger pools. Single jobs can also be dispatched. In-trip offers preserve the traveled route and existing deadlines, add positive profit, and restrict additional distance to `max(12, min(60, 0.20 × remaining_km))`. The technical page shows customer tariffs, edge weights, tie-breakers, load formulas and the numerical breakdown for a 3,900 UAH electronics delivery.
- Places and mapped roads come from the cited data. Customers, orders, configured vehicle capacities, GPS positions, traffic events, tariffs and payments are demonstration data. Simulation results are ranked per vehicle. The solver does not certify a fleet-wide optimum or perform bank transactions.

## Web API

Send JSON bodies with `Content-Type: application/json`. Monetary KPIs and ledger totals are EUR. Orders and receipts additionally preserve their original amount and currency. Booking time windows are relative hours from trip departure. A vehicle serves orders sequentially.

| Application | Method and path | Purpose |
| --- | --- | --- |
| All | `GET /api/health`, `/api/context`, `/api/atlas`, `/api/method` | Role and ports, FX, stops/road geometry and the worked technical example |
| Operator | `GET /api/bootstrap`, `/api/state`, `/api/events` | Dashboard state, then live SSE telemetry |
| Operator and driver | `POST /api/registrations` | Register a driver, a vehicle or both in one transaction using a unique `request_id`. Retrying the same payload returns the original IDs |
| Operator | `GET /api/vehicles`, `POST /api/fleet`, `POST /api/fleet/assignment` | Inspect a vehicle, edit seats, supported goods, tail lift, pallet truck and agent mode, or assign a driver |
| Operator | `GET /api/network?vehicle=VAN&traffic=typical` | Cost graph, both directional estimates and simulated road delays |
| Operator | `GET /api/orders`, `GET /api/sources`, `POST /api/settings` | Exchange and controls for feeds, agents, sources and traffic |
| Operator | `POST /api/parse`, `POST /api/orders` | Review a free-text draft, then validate and publish a structured order |
| Operator | `POST /api/optimize` | Rank routes for `{order_ids, vehicle_ids, scenario}` or structured order text |
| Operator | `POST /api/trips`, `GET /api/trips`, `POST /api/trips/{id}/orders` | Reserve orders, inspect trips or append an order |
| Operator | `POST /api/incidents`, `GET /api/ledger` | Report a delay or read settlements |
| Operator | `GET /api/currencies`, `POST /api/currencies/refresh` | Inspect or refresh reference rates |
| Driver | `GET /api/driver?driver=nataliia&offers=1` | Assigned vehicle, trip, position, receipts, recommendations and six client bookings per page. Use `booking` to search by reference and `booking_page` for the zero-based page |
| Driver | `POST /api/driver/vehicle`, `/api/driver/start` | Select an idle vehicle or accept a set of order IDs |
| Driver | `POST /api/driver/accept`, `/api/driver/report` | Revalidate and add an offered stop, or report a delay in minutes |
| Client | `POST /api/client/quote`, `POST /api/client/book` | Request a quote and confirm its price using an idempotent request ID |
| Client | `GET /api/client` | Track this browser's bookings, coordinates, ETA and receipts |

For a vehicle registration, send `vehicle: {type, name, plate, base, kg, m3, seats, goods, tail_lift_kg, pallet_jack}`. The vehicle type is one of `van`, `truck`, `tractor`, `minibus` or `car`. Supply `driver: {name, name_en?}` in the same request to assign the new pair. Freight orders and quotes accept `lift_load_kg` and `needs_pallet_jack`. On Render, prefix an API path with its role, for example `/client/api/client/quote`.

For example, the following quote uses a real mapped pair of stops and a demo fare in Polish złoty.

```sh
curl -s http://localhost:8002/api/client/quote \
  -H 'Content-Type: application/json' \
  -d '{"a":"VinnytsiaStation","b":"Stryzhavka","kind":"passenger","passengers":4,"currency":"PLN"}'
```

To book, add the returned `order.amount` as `accepted_amount` and a unique `request_id`. Keep the HTTP cookie for repeat requests and tracking. Operator scenarios accept fuel price and currency, toll and border multipliers, traffic level, return-to-base, minimum useful distance and paid-return requirements. Existing structured orders are supported, for example `PL1 | Lviv -> Warsaw | 5200 PLN | 800 kg | 8 m3 | 0-48 h | due 96 h`.

## Source layout and verification

| Path | Responsibility |
| --- | --- |
| `operator/`, `driver/`, `client/`, `technical/` | Separate SPA entry points and role-specific interactions |
| `app.py`, `portals.py`, `server.py`, `hosted.py` | Launch three local listeners with one worker, scoped HTTP APIs, SSE and public assets |
| `engine.py`, `geography.py`, `fleet.py` | Road selection, constraints, timeline, costs, vehicles, equipment and traffic |
| `store.py`, `workspaces.py`, `registration.py` | Persistent exchange, bookings, atomic reservations, recommendations and per-delivery settlement |
| `currencies.py`, `intake.py` | NBU conversions and English/Ukrainian order extraction |
| `data/`, `static/` | Shared road atlas, local road map, photography, type, role components and Leaflet |
| `sample_results.json` | Ranked route examples for all 16 vehicles, generated from the initial demo exchange |
| `tools/` | Optional maintainers' commands to rebuild the OSM road atlas and local map |

```sh
python3 test_app.py
python3 -m unittest -v test_live test_portals test_registration
```

The Python checks cover the original optimization benchmark, mixed currencies, text intake, directional road data, all 16 vehicles, equipment, seats, concurrent reservations, en-route insertion, driver-reported holds, cookie-scoped booking data, database upgrades and exactly-once receipts. Browser checks use a disposable database and three temporary ports. Playwright is a development tool.

```sh
npm install --no-save playwright@1.62.1
npx playwright install chromium webkit
node test_ui.cjs
node test_hosted_ui.cjs
CARGOFLOW_BROWSER=webkit node test_hosted_ui.cjs
```

`PLAYWRIGHT_MODULE` may point to an existing Playwright installation. The browser check covers a complete booking, live settlement, costs, interactive stop selection, offline map, both languages, mobile widths and all four pages. The hosted browser run verifies staff access, registration, a tail-lift booking and all three role guides using touch input. It measures each role at 320, 360, 390 and 430 pixels in portrait plus 844 pixels in landscape. Screenshots go to the operating system's temporary directory.

The design takes its orange accents, typography scale, open spacing and industrial photography cues from Промавтоматика. CargoFlow uses its own branding. Photographs are stored locally under the Unsplash license. Manrope and Leaflet include their license files. [Промавтоматика](https://pa.ua/) · [Warehouse photograph](https://images.unsplash.com/photo-1586528116311-ad8dd3c8310d) · [Truck photograph](https://images.unsplash.com/photo-1519003722824-194d4455a60c) · [Unsplash license](https://unsplash.com/license) · [Manrope](https://github.com/google/fonts/tree/main/ofl/manrope) · [Leaflet](https://leafletjs.com/) · [Natural Earth boundaries](https://www.naturalearthdata.com/) · [Ukraine outline](https://github.com/johan/world.geo.json/blob/master/countries/UKR.geo.json)
