import { $, api, ctx, esc, icon, roleNames, tr } from './portal-ui.js';

export async function requireAccount(role) {
  const { account } = await api('/api/auth/session');
  if (ctx.presentation) return account;
  if (account) {
    document.body.dataset.signedIn = role;
    const menu = document.querySelector('.role-menu > div');
    const name = document.createElement('strong');
    name.className = 'account-name';
    name.textContent = account.name;
    const signout = document.createElement('button');
    signout.className = 'account-exit';
    signout.id = 'signout';
    signout.textContent = tr('Вийти з кабінету', 'Sign out');
    signout.onclick = async () => {
      signout.disabled = true;
      try {
        await api('/api/auth/logout', {});
        location.replace(location.href);
      } catch (e) {
        signout.disabled = false;
        $('toasts').textContent = e.message;
      }
    };
    menu.prepend(name, signout);
    return account;
  }
  showSignIn(role);
  return null;
}

function showSignIn(role) {
  const driver = role === 'driver';
  document.body.dataset.signin = role;
  $('app').removeAttribute('aria-busy');
  const login = tr('Увійти', 'Sign in');
  const register = tr('Створити акаунт', 'Create account');
  $('app').innerHTML = `<section class="account-layout">
    <div class="account-photo ${role}"><div><p class="hero-kicker"><i class="flag"></i> ${roleNames[role]} · ${tr('Україна', 'Ukraine')}</p>
      <h1>${driver ? tr('Кабінет водія', 'Driver workspace') : tr('Кабінет клієнта', 'Client workspace')}</h1>
      <p>${driver ? tr('Оберіть рейс, знайдіть вантаж на зворотний шлях і стежте за своєю машиною.', 'Choose a trip, find a paying return load and follow your vehicle on the road.') : tr('Замовляйте перевезення та відстежуйте кожну доставку зі свого акаунту.', 'Book a delivery and track each shipment from your account.')}</p></div></div>
    <div class="account-panel"><div class="account-modes" role="group" aria-label="${tr('Доступ до кабінету', 'Account access')}">
      <button id="mode-login" type="button" aria-pressed="true">${login}</button><button id="mode-register" type="button" aria-pressed="false">${register}</button></div>
      <form class="flow" id="account-form"><h2 id="account-title"></h2>
      <label class="field" id="account-name-field" hidden>${tr('Ім’я та прізвище', 'Full name')}<input name="name" autocomplete="name" maxlength="80"></label>
      <label class="field">${tr('Електронна пошта', 'Email address')}<input name="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="254" required></label>
      <label class="field">${tr('Пароль', 'Password')}<input name="password" type="password" autocomplete="current-password" maxlength="256" aria-describedby="password-hint" required></label>
      <p id="password-hint" class="hint" hidden>${tr('Щонайменше 12 символів. Можна використати фразу.', 'Use at least 12 characters. A passphrase works well.')}</p>
      ${driver ? `<details id="invite-field" hidden><summary>${tr('Маєте запрошення диспетчера?', 'Have an operator invitation?')}</summary><label class="field">${tr('Код запрошення', 'Invitation code')}<input name="invite" maxlength="100" autocomplete="off" spellcheck="false"></label><p class="hint">${tr('Код відкриває ваш наявний профіль і призначене авто. Без коду буде створено новий профіль.', 'Use a code to link your existing driver profile and vehicle. Leave it blank to create a new profile.')}</p></details>` : ''}
      <p class="form-error" id="account-error" role="alert"></p><button class="btn primary" type="submit" id="account-submit"></button></form></div></section>`;
  const form = $('account-form'),
    fields = form.elements;
  let signup = false;
  function setMode(create) {
    signup = create;
    $('mode-login').setAttribute('aria-pressed', String(!create));
    $('mode-register').setAttribute('aria-pressed', String(create));
    $('account-title').textContent = create
      ? tr('Реєстрація', 'Register')
      : tr('Вхід до кабінету', 'Account sign-in');
    $('account-name-field').hidden = !create;
    fields.name.disabled = !create;
    fields.name.required = create;
    fields.password.autocomplete = create ? 'new-password' : 'current-password';
    fields.password.minLength = create ? 12 : 1;
    $('password-hint').hidden = !create;
    if (driver) $('invite-field').hidden = !create;
    $('account-error').textContent = '';
    $('account-submit').innerHTML = esc(create ? register : login) + ' ' + icon('arrow', 15);
  }
  $('mode-login').onclick = () => setMode(false);
  $('mode-register').onclick = () => setMode(true);
  form.onsubmit = async (e) => {
    e.preventDefault();
    $('account-submit').disabled = true;
    $('account-error').textContent = '';
    try {
      const data = { email: fields.email.value, password: fields.password.value };
      if (signup) {
        data.name = fields.name.value;
        if (driver) data.invite = fields.invite.value.trim();
      }
      await api('/api/auth/' + (signup ? 'register' : 'login'), data);
      location.replace(location.href);
    } catch (err) {
      $('account-error').textContent = err.message;
      $('account-submit').disabled = false;
    }
  };
  setMode(false);
}
