/* Validate the Render entry point and real touch workflows on small screens. */
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.CARGOFLOW_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let processUnderTest, browser, temp;
async function test() {
  temp = mkdtempSync(path.join(tmpdir(), 'cf-render-'));
  const secret = randomBytes(20).toString('hex');
  processUnderTest = spawn('python3', ['-u', 'hosted.py'], {
    cwd: __dirname,
    env: {
      ...process.env,
      PORT: '0',
      CARGOFLOW_HOST: '127.0.0.1',
      CARGOFLOW_DB: path.join(temp, 'db.sqlite3'),
      CARGOFLOW_STAFF_PASSWORD: secret,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let port,
    log = '';
  readline.createInterface({ input: processUnderTest.stdout }).on('line', (line) => {
    port = /HTTP port (\d+)/.exec(line)?.[1] || port;
  });
  processUnderTest.stderr.on('data', (d) => {
    log = (log + d).slice(-2000);
  });
  for (let i = 0; i < 120 && !port; i++) {
    if (processUnderTest.exitCode !== null) break;
    await sleep(100);
  }
  assert.ok(port, 'Hosted service failed to start. ' + log);
  const base = 'http://127.0.0.1:' + port;
  assert.equal((await fetch(base + '/healthz')).status, 200);
  assert.equal((await fetch(base + '/driver/api/driver')).status, 401);
  assert.equal((await fetch(base + '/operator/api/vehicles')).status, 401);
  assert.equal((await fetch(base + '/')).url, base + '/client/');
  browser = await (engine === 'webkit' ? webkit : chromium).launch();
  const phone = {
    ...devices['iPhone 13'],
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 1,
  };
  const staff = await browser.newContext({
    ...phone,
    httpCredentials: { username: 'dispatch', password: secret, origin: base },
  });
  const customer = await browser.newContext(phone);
  for (const ctx of [staff, customer])
    await ctx.route('https://tile.openstreetmap.org/**', (r) => r.abort());
  const [driver, op, client] = await Promise.all([
    staff.newPage(),
    staff.newPage(),
    customer.newPage(),
  ]);
  const errors = [];
  const pages = { driver, operator: op, client };
  if (engine === 'chromium') await op.route('**/operator/api/events', (route) => route.abort());
  for (const [role, p] of Object.entries(pages)) {
    p.on('pageerror', (e) => errors.push(role + ' ' + e.message));
    await p.goto(base + '/' + role + '/?lang=en', { waitUntil: 'domcontentloaded' });
    await p.locator('#app:not([aria-busy]) h1').waitFor();
    await p.locator('.role-menu summary').tap();
    assert.ok(
      (await p.locator('.role-menu a').evaluateAll((a) => a.map((e) => e.href))).every((x) =>
        x.startsWith(base + '/'),
      ),
    );
    await p.locator('.role-menu summary').tap();
    await p.locator('#guide-open').tap();
    await p.locator('#dialog[open] .guide-steps li').first().waitFor();
    assert.equal(await p.locator('.guide-steps li').count(), 3);
    assert.match(await p.locator('#dialog').innerText(), /fleet|vehicle|delivery/i);
    await p.getByRole('button', { name: 'Close', exact: true }).tap();
  }
  const settings = await op.request.post(base + '/operator/api/settings', {
    data: { feed: true, agents: false },
  });
  assert.ok(settings.ok());
  await driver.locator('#driver-register').tap();
  const form = driver.locator('#registration-form');
  await form.locator('[name=name]').fill('Марія Тестова');
  await form.locator('[name=model]').fill('Mobile lift van');
  await form.locator('[name=plate]').fill('QA 8412 CF');
  await form.locator('[name=base]').selectOption('VinnytsiaStation');
  await form.locator('[name=goods][value=glass]').check();
  await form.locator('[name=has_lift]').check();
  await form.locator('[name=lift]').fill('750');
  await form.locator('[name=jack]').check();
  await form.locator('button[type=submit]').tap();
  await driver.locator('#dialog').waitFor({ state: 'hidden', timeout: 8000 });
  await driver.locator('#driver-data').getByText('Mobile lift van', { exact: true }).waitFor();
  const driverId = await driver.locator('#driver-select').inputValue();
  const listing = await (await op.request.get(base + '/operator/api/vehicles')).json();
  const van = listing.find((v) => v.name === 'Mobile lift van');
  assert.equal(van.driver, driverId);
  assert.equal(van.tail_lift_kg, 750);
  assert.equal(listing.length, 17);
  await op.waitForFunction(() => document.querySelector('#vehicle')?.options.length === 17);
  await op.selectOption('#vehicle', van.id);
  await op.tap('#equipment');
  assert.equal(await op.locator('#fleet-form [name=lift]').inputValue(), '750');
  assert.equal(await op.locator('#fleet-form [name=jack]').isChecked(), true);
  await op.locator('[data-close]').tap();
  await client.locator('[data-example="glass"]').tap();
  const booking = client.locator('#booking-form');
  await booking.locator('[name=a]').selectOption('VinnytsiaStation');
  await booking.locator('[name=b]').selectOption('Stryzhavka');
  await booking.locator('[name=kg]').fill('600');
  await booking.locator('[name=need_lift]').check();
  await booking.locator('[name=lift_load]').fill('500');
  await booking.locator('[name=need_jack]').check();
  await client.tap('#preview');
  await client.locator('#quote').waitFor();
  assert.match(await client.locator('#quote').innerText(), /tail lift/);
  assert.ok((await client.locator('#quote').innerText()).includes(van.name));
  await client.tap('#book');
  const booked = client.locator('[data-booking]').first();
  await booked.waitFor();
  const orderId = await booked.getAttribute('data-booking');
  const exchangeRow = (id) => op.locator('#order-rows tr').filter({ hasText: id });
  await exchangeRow(orderId).getByText('Awaiting driver').waitFor({ timeout: 20000 });
  const claim = driver.locator(`[data-client-id="${orderId}"] [data-claim]`);
  await claim.waitFor({ timeout: 15000 });
  await claim.tap();
  await client
    .locator('#track-info')
    .getByText(/Марія Тестова/)
    .waitFor();
  await exchangeRow(orderId).getByText('In transit').waitFor({ timeout: 20000 });

  await client.tap('[data-example="krakow"]');
  await client.tap('#preview');
  await client.tap('#book');
  await client.waitForFunction(
    (previous) => document.querySelector('[data-booking]')?.dataset.booking !== previous,
    orderId,
  );
  const exportId = await client.locator('[data-booking]').first().getAttribute('data-booking');
  await exchangeRow(exportId).waitFor({ timeout: 20000 });
  await op.selectOption('#order-region', 'international');
  await op.selectOption('#source-filter', 'client');
  await op.locator('#order-search').fill(exportId.toLowerCase());
  await exchangeRow(exportId).getByRole('button', { name: 'Assign vehicle' }).tap();
  await op.locator('#dialog select[name=vehicle]').selectOption('SHUTTLE');
  await op.getByRole('button', { name: 'Confirm assignment' }).tap();
  await op.locator('#dialog').waitFor({ state: 'hidden' });
  await client
    .locator('#track-info')
    .getByText(/Nataliia/)
    .waitFor();
  await driver.selectOption('#driver-select', 'nataliia');
  await driver.locator('#current').getByText(exportId, { exact: false }).waitFor();
  await driver.locator('#booking-search').fill(exportId.toLowerCase());
  const exportCard = driver.locator(`[data-client-id="${exportId}"]`);
  await exportCard.getByText('In transit').waitFor();
  assert.equal(await exportCard.locator('[data-claim]').count(), 0);
  for (const [role, p] of Object.entries(pages)) {
    for (const [width, height] of [
      [320, 680],
      [360, 800],
      [390, 844],
      [430, 932],
      [844, 390],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(100);
      const layout = await p.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        viewport: innerWidth,
      }));
      if (layout.page > width || layout.viewport !== width) {
        await p.screenshot({
          path: path.join(tmpdir(), 'cargoflow-width-' + role + '-' + engine + '.png'),
          fullPage: true,
        });
      }
      assert.ok(
        layout.page <= width && layout.viewport === width,
        role + ' overflows ' + width + ' ' + JSON.stringify(layout),
      );
      if (width === 360) {
        await p.locator('#guide-open').tap();
        const rect = await p.locator('#dialog').boundingBox();
        assert.ok(rect.x >= 0 && rect.x + rect.width <= width && rect.height <= height);
        await p.locator('[data-close]').tap();
        const target = await p
          .locator(
            role === 'operator' ? '#add-order' : role === 'driver' ? '#change-car' : '#preview',
          )
          .boundingBox();
        assert.ok(target.height >= 44, role + ' action too small');
        await p.screenshot({
          path: path.join(tmpdir(), 'cargoflow-' + role + '-touch-' + engine + '.png'),
        });
      }
    }
  }
  await op.locator('#register-fleet').tap();
  const add = op.locator('#registration-form');
  await add.locator('[name=mode]').selectOption('driver');
  await add.locator('[name=name]').fill('Solo Driver');
  await add.locator('button[type=submit]').tap();
  await op.locator('#dialog').waitFor({ state: 'hidden' });
  await driver.waitForFunction(() =>
    [...document.querySelector('#driver-select').options].some((o) => o.text === 'Solo Driver'),
  );
  await driver.locator('#driver-select').selectOption({ label: 'Solo Driver' });
  await driver.getByText('No vehicle assigned yet', { exact: true }).waitFor();
  await driver.tap('#change-car');
  assert.equal(await driver.locator('#vehicle-choice [name=vehicle]').isDisabled(), true);
  await driver.locator('#dialog [data-close]').tap();
  for (const p of Object.values(pages)) {
    await p.selectOption('#lang', 'uk');
    await p.locator('#guide-open').tap();
    await p.getByRole('heading', { name: 'Як користуватися' }).waitFor();
    assert.equal(await p.locator('.guide-steps li').count(), 3);
    await p.locator('[data-close]').tap();
  }
  assert.deepEqual(errors, []);
  console.log(
    'Passed hosted routing and staff access, live client bookings, driver acceptance, operator assignment to Kraków, shared tracking, role guides and 15 mobile layout checks.',
  );
}
test()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close();
    if (
      processUnderTest &&
      processUnderTest.exitCode === null &&
      processUnderTest.signalCode === null
    ) {
      const exited = once(processUnderTest, 'exit');
      processUnderTest.kill('SIGTERM');
      await exited;
    }
    if (temp) rmSync(temp, { recursive: true, force: true });
  });
