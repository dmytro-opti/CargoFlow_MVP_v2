/* Shared browser steps for disposable client and driver accounts. */
const { randomBytes } = require('node:crypto');

async function registerAccount(page, name, invite = '') {
  const email = randomBytes(10).toString('hex') + '@example.test';
  const password = randomBytes(24).toString('base64url');
  await page.locator('#mode-register').click();
  const form = page.locator('#account-form');
  await form.locator('[name=name]').fill(name);
  await form.locator('[name=email]').fill(email);
  await form.locator('[name=password]').fill(password);
  if (invite) {
    await form.locator('#invite-field summary').click();
    await form.locator('[name=invite]').fill(invite);
  }
  await form.locator('button[type=submit]').click();
  await page.locator('body[data-signed-in] #app:not([aria-busy]) h1').waitFor();
  return { email, password };
}

async function inviteDriver(operator, id) {
  await operator.locator('#invite-driver').click();
  const form = operator.locator('#invite-driver-form');
  await form.locator('[name=driver]').selectOption(id);
  await form.locator('button[type=submit]').click();
  await form.locator('[name=code]:visible').waitFor();
  const code = await form.locator('[name=code]').inputValue();
  await operator.locator('#dialog [data-close]').click();
  return code;
}

async function signOut(page) {
  await page.locator('.role-menu summary').click();
  await page.locator('#signout').click();
  await page.locator('#account-form').waitFor();
}
module.exports = { registerAccount, inviteDriver, signOut };
