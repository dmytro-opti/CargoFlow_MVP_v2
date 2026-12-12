/* End-to-end checks run against a private, disposable three-portal simulation. */
const assert = require('node:assert/strict');
const { registerAccount, inviteDriver } = require('./test_account_ui.cjs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let browser, server, directory;

async function startSuite() {
  directory = mkdtempSync(path.join(tmpdir(), 'cargoflow-portals-'));
  server = spawn(
    'python3',
    [
      '-u',
      'app.py',
      '--operator-port',
      '0',
      '--driver-port',
      '0',
      '--client-port',
      '0',
      '--db',
      path.join(directory, 'test.sqlite3'),
      '--no-feed',
    ],
    { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const urls = {};
  let logs = '';
  server.stderr.on('data', (data) => {
    logs = (logs + data).slice(-1800);
  });
  readline.createInterface({ input: server.stdout }).on('line', (line) => {
    const match = /^(operator|driver|client)\s+http:\/\/localhost:(\d+)$/.exec(line);
    if (match) urls[match[1]] = 'http://127.0.0.1:' + match[2];
  });
  for (let i = 0; i < 100; i++) {
    if (Object.keys(urls).length === 3) return urls;
    if (server.exitCode !== null) break;
    await sleep(100);
  }
  throw Error('Could not start the test suite. ' + logs);
}

async function cleanUp() {
  await browser?.close();
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    await exited;
  }
  if (directory) rmSync(directory, { recursive: true, force: true });
}
async function json(page, url) {
  const res = await page.request.get(url);
  assert.equal(res.status(), 200);
  return res.json();
}
async function ready(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.locator('#app:not([aria-busy]) h1').waitFor();
}
async function until(check, timeout = 14000) {
  const deadline = Date.now() + timeout;
  do {
    if (await check()) return;
    await sleep(230);
  } while (Date.now() < deadline);
  throw Error('Timed out waiting for live state');
}
async function test() {
  const url = await startSuite();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  // Test the saved OSM geometry deterministically, including loss of remote raster tiles.
  await context.route('https://tile.openstreetmap.org/**', (route) => route.abort());
  const errors = [];
  const [op, driver, client, tech] = await Promise.all(
    Array.from({ length: 4 }, () => context.newPage()),
  );
  for (const p of [op, driver, client, tech]) p.on('pageerror', (e) => errors.push(e.message));
  await Promise.all([
    ready(op, url.operator),
    ready(driver, url.driver),
    ready(client, url.client),
    ready(tech, url.operator + '/technical'),
  ]);
  const initial = await json(op, url.operator + '/api/state');
  assert.equal(initial.vehicles.length, 16);
  assert.equal(initial.trips.length, 15);
  assert.equal(new Set(initial.vehicles.map((v) => v.name)).size, 16);
  assert.equal(new Set(initial.vehicles.map((v) => v.driver)).size, 16);
  await registerAccount(driver, 'Наталія Бондар', await inviteDriver(op, 'nataliia'));
  await registerAccount(client, 'Віктор Клієнт');
  assert.match(await driver.locator('#driver-name').innerText(), /Наталія/);
  assert.match(await tech.locator('#backhaul').innerText(), /ΔΠ/);
  assert.equal(await op.locator('#vehicle option').count(), 16);
  assert.match(await op.locator('h1').innerText(), /Диспетчерська/);
  assert.match(await tech.locator('#example').innerText(), /Стрижавка/);
  await op.locator('.road-tag').first().click({ force: true });
  await op.locator('#dialog[open]').waitFor();
  assert.match(await op.locator('#dialog').innerText(), /OSM|OpenStreetMap/);
  const direction = await op.locator('#dialog h2').innerText();
  await op.locator('#reverse-road').click();
  assert.notEqual(await op.locator('#dialog h2').innerText(), direction);
  await op.locator('#focus-road').click();
  await op.selectOption('#map-label', 'distance');
  await op.locator('[data-scope="europe"]').click();
  assert.equal(await op.locator('.city-group').count(), 25);
  await op.locator('[data-scope="ukraine"]').click();
  assert.equal(await op.locator('.city-group').count(), 18);
  await op.selectOption('#currency', 'PLN');
  assert.match(await op.locator('#m-revenue').innerText(), /PLN|zł/);
  await op.selectOption('#currency', 'MDL');
  assert.match(await op.locator('#m-revenue').innerText(), /MDL/);
  await op.click('#more-fleet');
  assert.equal(await op.locator('.driver-card').count(), 16);
  await op.click('#hero-add');
  await op.fill(
    '#intake-text',
    'Якушинці → Літин, скло, 280 кг, 3 м³, 5950 грн. Забрати за 6 год, доставити за 36 год.',
  );
  await op.click('#parse-order');
  await op.locator('#order-form:visible').waitFor();
  assert.equal(await op.locator('#order-form [name=a]').inputValue(), 'Yakushyntsi');
  assert.equal(await op.locator('#order-form [name=type]').inputValue(), 'glass');
  await op.fill('#order-form [name=id]', 'QA-GLASS');
  await op.click('#order-form button[type=submit]');
  await op.locator('#dialog').waitFor({ state: 'hidden' });
  await op.fill('#order-search', 'QA-GLASS');
  const textOrder = op.locator('#order-rows tr').filter({ hasText: 'QA-GLASS' });
  await textOrder.getByText('Від диспетчера', { exact: true }).waitFor();
  await op.fill('#order-search', '');
  await driver.selectOption('#booking-filter', 'ineligible');
  const incompatible = driver.locator('[data-client-id="QA-GLASS"]');
  await incompatible.locator('button:disabled').waitFor();
  await incompatible.getByText('Від диспетчера', { exact: true }).waitFor();
  assert.match(await incompatible.getAttribute('class'), /unavailable/);
  await driver.selectOption('#booking-filter', 'eligible');
  await incompatible.waitFor({ state: 'detached' });
  console.log(
    'Passed fleet, map graph and labels, offline geometry, overseas view, FX, text intake and methodology.',
  );
  await client.locator('#map .leaflet-local-map-pane canvas').waitFor({ state: 'attached' });
  await client.locator('path[data-stop="Vinnytsia"]').dispatchEvent('click');
  await client.getByRole('button', { name: 'Забрати тут' }).click();
  assert.equal(await client.locator('#booking-form [name=a]').inputValue(), 'Vinnytsia');
  await client.click('[data-example="glass"]');
  assert.equal(await client.locator('[name=passengers]').isVisible(), false);
  assert.equal(await client.locator('[name=kg]').isVisible(), true);
  await client.click('[data-example="station"]');
  assert.equal(await client.locator('[name=kg]').isVisible(), false);
  await client.selectOption('#booking-form [name=currency]', 'MDL');
  await client.click('#preview');
  await client.locator('#book').waitFor();
  assert.match(await client.locator('#quote').innerText(), /MDL/);
  await client.click('#book');
  await client.locator('[data-booking]').waitFor();
  const id = await client.locator('[data-booking]').first().getAttribute('data-booking');
  const other = await browser.newContext();
  assert.equal((await other.request.get(url.client + '/api/client')).status(), 401);
  await other.close();
  const claim = driver.locator(`[data-client-id="${id}"] [data-claim]`);
  await claim.waitFor({ timeout: 15000 });
  await claim.click();
  await driver.locator('#current').getByText(new RegExp(id)).waitFor();
  await client
    .locator('#track-info')
    .getByText(/Наталія Бондар/)
    .waitFor();
  await op.selectOption('#vehicle', 'SHUTTLE');
  await op.locator('#recommendations').getByText(id, { exact: true }).waitFor();
  const extra = driver.locator('#offers .route-card').filter({ hasText: 'ST-105' });
  await extra.locator('.backhaul-note').waitFor();
  await extra.locator('[data-preview]').click();
  await driver.locator('.road-tag').first().dispatchEvent('click');
  await driver.locator('.map-inspector [data-reverse-road]').click();
  await driver.locator('.map-inspector [data-zoom-road]').click();
  await driver.locator('.leaflet-popup-close-button').click();
  await extra.locator('[data-take]').click();
  await driver
    .locator('#current')
    .getByText(/ST-105/)
    .waitFor();
  await driver.click('#follow');
  await driver.locator('.vehicle-inspector [data-motion]').waitFor();
  await driver.locator('.map-follow-stop').click();
  await driver
    .locator('.leaflet-popup')
    .filter({ has: driver.locator('.vehicle-inspector') })
    .getByRole('button', { name: 'Close popup' })
    .click();
  const one = await json(driver, url.driver + '/api/driver?driver=nataliia&offers=0');
  await driver.click('#report-open');
  await driver.fill('#report [name=minutes]', '12');
  await driver.click('#report button');
  await driver.locator('#dialog').waitFor({ state: 'hidden' });
  const delayed = await json(driver, url.driver + '/api/driver?driver=nataliia&offers=0');
  assert.equal(delayed.trip.reports.at(-1).minutes, 12);
  assert.ok(Math.abs(delayed.trip.route.hours - one.trip.route.hours - 0.2) < 1e-5);
  assert.ok(Math.abs(delayed.trip.route.profit - one.trip.route.profit + 2.4) < 0.02);
  const started = delayed.position;
  await until(async () => {
    const s = await json(driver, url.driver + '/api/driver?driver=nataliia&offers=0');
    return (
      s.position &&
      (Math.abs(s.position.lat - started.lat) > 0.0001 ||
        Math.abs(s.position.lon - started.lon) > 0.0001)
    );
  }, 35000);
  console.log(
    'Passed client booking, driver acceptance, profitable return pickup, traffic report, live marker and cross-portal tracking.',
  );
  await until(
    async () =>
      Boolean(
        (await json(client, url.client + '/api/client')).bookings.find((x) => x.order.id === id)
          ?.paid_at,
      ),
    50000,
  );
  await client.locator('#track-info .positive').waitFor();
  const ledger = await json(op, url.operator + '/api/ledger');
  assert.ok(ledger.revenue > 0);
  assert.equal(
    ledger.payments.filter((p) => p.order_id === id && p.driver_id === 'nataliia').length,
    1,
  );
  assert.match(await op.locator('#m-paid').innerText(), /\d/);
  const received = (await json(driver, url.driver + '/api/driver?driver=nataliia&offers=0'))
    .received;
  assert.ok(received.revenue > 0 && received.deliveries >= 1);
  const accepted = (await json(op, url.operator + '/api/state')).trips.flatMap(
    (t) => t.route.orders,
  );
  assert.equal(new Set(accepted).size, accepted.length);
  const changed = await op.request.post(url.operator + '/api/settings', {
    data: { feed: true, agents: true },
  });
  assert.equal(changed.status(), 200);
  await until(
    async () => (await json(op, url.operator + '/api/state')).orders.some((o) => o.generated),
    10500,
  );
  await tech.selectOption('#lang', 'en');
  await tech.getByRole('heading', { name: 'How CargoFlow plans a trip' }).waitFor();
  for (const [role, p] of Object.entries({ operator: op, driver, client, technical: tech })) {
    await p.evaluate(() => scrollTo(0, 0));
    await p.screenshot({ path: path.join(tmpdir(), 'cargoflow-' + role + '-desktop.png') });
    await p.setViewportSize({ width: 390, height: 844 });
    await p.waitForTimeout(200);
    const width = await p.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, role + ' overflows at ' + width + 'px');
    await p.screenshot({ path: path.join(tmpdir(), 'cargoflow-' + role + '-mobile.png') });
  }
  assert.deepEqual(errors, []);
  console.log(
    'Passed per-delivery settlement and receipts, five-second order feed, language switching and four responsive pages.',
  );
}
test()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(cleanUp);
