/* Validate the Render entry point and real touch workflows on small screens. */
const assert = require('node:assert/strict');
const { registerAccount, inviteDriver, signOut } = require('./test_account_ui.cjs');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { chromium, webkit, devices } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const engine = process.env.CARGOFLOW_BROWSER === 'webkit' ? 'webkit' : 'chromium';
const presentation = process.argv.includes('--presentation');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let processUnderTest, browser, temp;
async function checkPresentation(base, phone) {
  const guest = await browser.newContext(phone);
  await guest.route('https://tile.openstreetmap.org/**', (route) => route.abort());
  const [op, client, driver] = await Promise.all(
    ['/', '/client/', '/driver/'].map(async (url) => {
      const page = await guest.newPage();
      const response = await page.goto(base + url + '?lang=en', { waitUntil: 'domcontentloaded' });
      assert.equal(response.status(), 200);
      await page.locator('#app:not([aria-busy]) h1').waitFor();
      return page;
    }),
  );
  assert.equal(new URL(op.url()).pathname, '/operator/');
  const deck = await guest.newPage();
  await deck.goto(base + '/presentation/');
  await deck.locator('#tractor option[value="CAR"]').waitFor({ state: 'attached' });
  assert.equal(await deck.locator('#tractor option').count(), 16);
  await deck.selectOption('#tractor', 'CAR');
  await deck.locator('#fare-example').filter({ hasText: 'TR-CAR-1' }).waitFor();
  await deck.selectOption('#tractor', 'SHUTTLE');
  await deck.locator('#fare-formula').filter({ hasText: '0,18 × n' }).waitFor();
  assert.equal(await deck.locator('.codes img').count(), 3);
  await deck.close();
  const settings = await op.request.post(base + '/operator/api/settings', {
    data: { feed: false, agents: false },
  });
  assert.ok(settings.ok());
  await op.locator('#hero-add').tap();
  await op.locator('[data-mode=form]').tap();
  await op.locator('#order-form [name=id]').fill('PRESENTATION-ORDER');
  await op.locator('#order-form [name=amount]').fill('50000');
  const saved = op.waitForResponse(
    (r) => r.url() === base + '/operator/api/orders' && r.request().method() === 'POST',
  );
  await op.locator('#order-form button[type=submit]').tap();
  const response = await saved;
  assert.equal(response.status(), 201, await response.text());
  await op.locator('#dialog').waitFor({ state: 'hidden' });
  await driver.locator('#booking-search').fill('PRESENTATION-ORDER');
  await driver.locator('[data-client-id="PRESENTATION-ORDER"]').getByText('Operator order').waitFor();
  await client.locator('[data-example=station]').tap();
  await client.locator('#preview').tap();
  await client.locator('#book').tap();
  const booking = client.locator('[data-booking]').first();
  await booking.waitFor();
  const id = await booking.getAttribute('data-booking');
  await driver.locator('#booking-search').fill(id);
  const card = driver.locator(`[data-client-id="${id}"]`);
  await card.getByText('Client booking').waitFor();
  await card.locator('[data-claim]').tap();
  await op.locator('#order-rows tr').filter({ hasText: id }).getByText('In transit').waitFor();
  await client.reload({ waitUntil: 'domcontentloaded' });
  await client.locator(`[data-booking="${id}"]`).waitFor();
  const other = await browser.newContext();
  const tracking = await (await other.request.get(base + '/client/api/client')).json();
  assert.deepEqual(tracking.bookings, []);
  await other.close();
  assert.ok(existsSync(path.join(temp, 'db.sqlite3.presentation.sqlite3')));
  assert.ok(!existsSync(path.join(temp, 'db.sqlite3')));
  await guest.close();
  console.log(
    'Verified passwordless operator order creation, client booking, driver acceptance, live tracking and separate presentation storage.',
  );
}
async function test() {
  temp = mkdtempSync(path.join(tmpdir(), 'cf-render-'));
  const secret = randomBytes(20).toString('hex');
  processUnderTest = spawn('python3', ['-u', 'hosted.py', ...(presentation ? ['--presentation'] : [])], {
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
  browser = await (engine === 'webkit' ? webkit : chromium).launch();
  const phone = {
    ...devices['iPhone 13'],
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 1,
  };
  if (presentation) return checkPresentation(base, phone);
  assert.equal((await fetch(base + '/driver/api/driver')).status, 401);
  assert.equal((await fetch(base + '/operator/api/vehicles')).status, 401);
  assert.equal((await fetch(base + '/')).url, base + '/client/');
  const staff = await browser.newContext({
    ...phone,
    httpCredentials: { username: 'dispatch', password: secret, origin: base },
  });
  const customer = await browser.newContext(phone);
  const courier = await browser.newContext(phone);
  for (const ctx of [staff, customer, courier])
    await ctx.route('https://tile.openstreetmap.org/**', (r) => r.abort());
  const [driver, op, client] = await Promise.all([
    courier.newPage(),
    staff.newPage(),
    customer.newPage(),
  ]);
  const errors = [];
  const pages = { driver, operator: op, client };
  let clientCredentials;
  if (engine === 'chromium') await op.route('**/operator/api/events', (route) => route.abort());
  for (const [role, p] of Object.entries(pages)) {
    p.on('pageerror', (e) => errors.push(role + ' ' + e.message));
    await p.goto(base + '/' + role + '/?lang=en', { waitUntil: 'domcontentloaded' });
    await p.locator('#app:not([aria-busy]) h1').waitFor();
    if (role !== 'operator') {
      await p.setViewportSize({ width: 320, height: 680 });
      await p.locator('#account-submit').waitFor();
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), 320);
      const credentials = await registerAccount(
        p,
        role === 'driver' ? 'Марія Тестова' : 'Customer',
      );
      if (role === 'client') clientCredentials = credentials;
      await p.setViewportSize(phone.viewport);
    }
    await p.locator('.role-menu summary').tap();
    assert.ok(
      (await p.locator('.role-menu a').evaluateAll((a) => a.map((e) => e.href))).every((x) =>
        x.startsWith(base + '/'),
      ),
    );
    await p.locator('.role-menu summary').tap();
    await p.locator('#guide-open').tap();
    await p.locator('#dialog[open] .guide-steps li').first().waitFor();
    assert.ok((await p.locator('.guide-steps li').count()) >= 3);
    assert.match(await p.locator('#dialog').innerText(), /fleet|vehicle|delivery/i);
    await p.getByRole('button', { name: 'Close', exact: true }).tap();
  }
  const settings = await op.request.post(base + '/operator/api/settings', {
    data: { feed: true, agents: false },
  });
  assert.ok(settings.ok());
  await driver.locator('#driver-register').tap();
  const form = driver.locator('#registration-form');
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
  const driverId = (await (await driver.request.get(base + '/driver/api/auth/session')).json())
    .account.subject;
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
  await exchangeRow(orderId).getByText('Client booking', { exact: true }).waitFor();
  const clientCard = driver.locator(`[data-client-id="${orderId}"]`);
  await clientCard.getByText('Client booking', { exact: true }).waitFor();
  const background = (el) => getComputedStyle(el).backgroundColor;
  const clientTint = await clientCard.evaluate(background);
  const claim = clientCard.locator('[data-claim]');
  await claim.waitFor({ timeout: 15000 });
  await claim.tap();
  await client
    .locator('#track-info')
    .getByText(/Марія Тестова/)
    .waitFor();
  await exchangeRow(orderId).getByText('In transit').waitFor({ timeout: 20000 });

  const returnId = 'MOBILE-RETURN';
  const returnOrder = await op.request.post(base + '/operator/api/orders', {
    data: {
      source: 'manual',
      order: {
        id: returnId,
        a: 'Stryzhavka',
        b: 'VinnytsiaStation',
        kind: 'cargo',
        goods: 'glass',
        kg: 300,
        m3: 2,
        early: 0,
        late: 48,
        due: 96,
        currency: 'UAH',
        amount: 7500,
      },
    },
  });
  assert.equal(returnOrder.status(), 201);
  await driver.locator('#booking-search').fill(returnId);
  await driver.selectOption('#booking-filter', 'eligible');
  const returnCard = driver.locator(`[data-client-id="${returnId}"]`);
  await returnCard.getByText('Operator order').waitFor();
  await exchangeRow(returnId).getByText('Operator order', { exact: true }).waitFor();
  const firstRows = op.locator('#order-rows tr');
  assert.equal(await firstRows.nth(0).locator('strong').innerText(), returnId);
  assert.equal(await firstRows.nth(1).locator('strong').innerText(), orderId);
  assert.equal(await firstRows.nth(2).locator('.order-origin').count(), 0);
  const rowColors = await firstRows.evaluateAll((rows) =>
    rows.slice(0, 3).map((row) => getComputedStyle(row).backgroundColor),
  );
  assert.equal(new Set(rowColors).size, 3);
  assert.equal(rowColors[0], await returnCard.evaluate(background));
  assert.equal(rowColors[1], clientTint);
  await returnCard.getByRole('button', { name: 'Add to trip' }).tap();
  await driver.locator('#current').getByText(new RegExp(returnId)).waitFor();
  await exchangeRow(returnId).getByText('In transit').waitFor({ timeout: 20000 });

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
  const nataliiaCode = await inviteDriver(op, 'nataliia');
  await signOut(driver);
  await registerAccount(driver, 'Nataliia', nataliiaCode);
  await driver.locator('#current').getByText(exportId, { exact: false }).waitFor();
  await driver.locator('#booking-search').fill(exportId.toLowerCase());
  const exportCard = driver.locator(`[data-client-id="${exportId}"]`);
  await exportCard.getByText('In transit').waitFor();
  await exportCard.getByText('Client booking', { exact: true }).waitFor();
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
  const allDrivers = (await (await op.request.get(base + '/operator/api/context')).json()).drivers;
  const solo = Object.keys(allDrivers).find((id) => allDrivers[id].en === 'Solo Driver');
  assert.ok(solo);
  await signOut(driver);
  await registerAccount(driver, 'Solo Driver', await inviteDriver(op, solo));
  await driver.getByText('No vehicle assigned yet', { exact: true }).waitFor();
  await driver.tap('#change-car');
  assert.equal(await driver.locator('#vehicle-choice [name=vehicle]').isDisabled(), true);
  await driver.locator('#dialog [data-close]').tap();
  for (const p of Object.values(pages)) {
    await p.selectOption('#lang', 'uk');
    await p.locator('#guide-open').tap();
    await p.getByRole('heading', { name: 'Як користуватися' }).waitFor();
    assert.ok((await p.locator('.guide-steps li').count()) >= 3);
    await p.locator('[data-close]').tap();
  }
  await signOut(client);
  await client.locator('[name=email]').fill(clientCredentials.email);
  await client.locator('[name=password]').fill(clientCredentials.password);
  await client.locator('#account-submit').click();
  await client.locator(`[data-booking="${orderId}"]`).waitFor();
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
