import { showGuide } from './guide.js';
import { icon } from './icons.js';

export const $ = (id) => document.getElementById(id);
const queryLang = new URLSearchParams(location.search).get('lang');
export const lang = ['uk', 'en'].includes(queryLang)
  ? queryLang
  : localStorage.getItem('cf-lang') === 'en'
    ? 'en'
    : 'uk';
localStorage.setItem('cf-lang', lang);
document.documentElement.lang = lang;
export const tr = (uk, en) => (lang === 'uk' ? uk : en);
export const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export { icon };
export const fmt = (n, digits = 0) =>
  new Intl.NumberFormat(tr('uk-UA', 'en-GB'), { maximumFractionDigits: digits }).format(n ?? 0);
export function duration(hours) {
  const m = Math.max(0, Math.round((hours || 0) * 60));
  return `${Math.floor(m / 60)} ${tr('год', 'h')} ${String(m % 60).padStart(2, '0')} ${tr('хв', 'min')}`;
}
export const goods = {
  general: tr('Звичайний вантаж', 'General freight'),
  glass: tr('Скло', 'Glass'),
  electronics: tr('Електроніка', 'Electronics'),
  passengers: tr('Пасажири', 'Passengers'),
  service: tr('Виїзд електрика', 'Electrician visit'),
};
export const situations = {
  clear: tr('Вільна дорога', 'Clear road'),
  congestion: tr('Затор', 'Traffic jam'),
  roadworks: tr('Дорожні роботи', 'Roadworks'),
  rain: tr('Сильний дощ', 'Heavy rain'),
};
export const phases = {
  Handling: tr('На зупинці', 'At stop'),
  'Rest / border': tr('Перерва або кордон', 'Break or border'),
  'On delivery': tr('Виконує замовлення', 'On delivery'),
  'Driving empty': tr('Порожній перегін', 'Driving empty'),
  Completed: tr('Завершено', 'Completed'),
  ...situations,
};
export const statuses = {
  available: tr('Очікує водія', 'Awaiting driver'),
  reserved: tr('У рейсі', 'In transit'),
  completed: tr('Доставлено й оплачено', 'Delivered and paid'),
};
export const roleNames = {
  operator: tr('Диспетчер', 'Operator'),
  driver: tr('Водій', 'Driver'),
  client: tr('Клієнт', 'Client'),
};
export const sources = {
  exchange: tr('Біржа вантажів', 'Cargo exchange'),
  partners: tr('Партнери', 'Partner network'),
  dispatch: tr('Диспетчерська', 'Dispatch inbox'),
  text: tr('Із повідомлення', 'Text intake'),
  manual: tr('Вручну', 'Manual orders'),
  client: tr('Кабінет клієнта', 'Client bookings'),
};
export function orderOrigin(order) {
  if (order.submitted_by === 'client' || order.submitted_by === 'operator')
    return order.submitted_by;
  // Older bookings and manual or reviewed text orders only recorded the intake source.
  if (order.source === 'client') return 'client';
  return order.source === 'manual' || order.source === 'text' ? 'operator' : '';
}
export function orderOriginBadge(origin) {
  if (!origin) return '';
  const label =
    origin === 'client'
      ? tr('Від клієнта', 'Client booking')
      : tr('Від диспетчера', 'Operator order');
  return `<span class="order-origin" data-origin="${origin}">${label}</span>`;
}
export const costLabels = {
  fuel: tr('Пальне', 'Fuel'),
  driver: tr('Час водія', 'Driver time'),
  wear: tr('Знос автомобіля', 'Vehicle wear'),
  tolls: tr('Платні дороги', 'Road tolls'),
  border_fees: tr('Збори на кордоні', 'Border fees'),
  handling: tr('Обробка замовлень', 'Order handling'),
};
export let ctx, atlas;
export let currency = localStorage.getItem('cf-currency') || 'UAH';
export const city = (id) => atlas?.places[id]?.[lang] || id;
export const money = (eur, digits = 0, code = currency) =>
  amount(eur * (ctx?.fx.rates[code] || 1), code, digits);
export function amount(n, code = 'UAH', digits = 0) {
  return new Intl.NumberFormat(tr('uk-UA', 'en-GB'), {
    style: 'currency',
    currency: code,
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  }).format(n);
}
export function option(value, label, selected = false) {
  return `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
}
export function places(selected) {
  return Object.entries(atlas.places)
    .sort(
      ([, a], [, b]) =>
        Number(b.country === 'UA') - Number(a.country === 'UA') ||
        a[lang].localeCompare(b[lang], lang),
    )
    .map(([id, p]) => option(id, `${p[lang]} · ${p.country}`, id === selected))
    .join('');
}
export function orderType(o) {
  const label =
    goods[
      o.kind === 'service'
        ? 'service'
        : o.kind === 'passenger'
          ? 'passengers'
          : o.goods || 'general'
    ];
  return [
    label,
    o.lift_load_kg
      ? tr('гідроборт', 'tail lift') + ' ' + fmt(o.lift_load_kg) + ' ' + tr('кг', 'kg')
      : '',
    o.needs_pallet_jack ? tr('рокла', 'pallet truck') : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
export function load(o) {
  return o.kind === 'passenger'
    ? `${o.passengers} ${tr('пас.', 'pass.')}`
    : o.kind === 'service'
      ? duration(o.service_hours)
      : `${fmt(o.kg, 1)} ${tr('кг', 'kg')} · ${fmt(o.m3, 2)} м³`;
}
export function vehicleName(v) {
  return v.name === 'Service vehicle' ? tr('Сервісне авто', 'Service vehicle') : v.name;
}
export function errorText(message) {
  const pairs = [
    [/incorrect email or password/i, 'Хибна адреса електронної пошти або пароль.'],
    [
      /valid email|email address and password/i,
      'Введіть коректну адресу електронної пошти й пароль.',
    ],
    [/password of 12/i, 'Пароль повинен містити від 12 до 256 символів.'],
    [
      /invalid or expired driver invitation/i,
      'Цей код недійсний або вже використаний. Запитайте новий у диспетчера.',
    ],
    [/already has an account/i, 'У цього водія вже є акаунт.'],
    [/unable to create this account/i, 'Не вдалося створити акаунт. Спробуйте увійти.'],
    [/too many attempts/i, 'Забагато спроб. Спробуйте знову через десять хвилин.'],
    [/sign in to this workspace/i, 'Увійдіть до свого кабінету.'],
    [/operator paused this source/i, 'Диспетчер призупинив це джерело.'],
    [/number plate is already/i, 'Автомобіль із таким номером уже зареєстровано.'],
    [
      /tail lift|heaviest lifted|handling equipment/i,
      'Перевірте оснащення та вагу найважчого місця. Вона не може перевищувати масу вантажу.',
    ],
    [/assign a driver|unassigned vehicle/i, 'Спочатку закріпіть вільний автомобіль за водієм.'],
    [/check the|registration reference/i, 'Перевірте дані реєстрації.'],

    [
      /already claimed|no longer available|no longer feasible/i,
      'Це замовлення вже зайняте або маршрут змінився. Оновіть пропозиції.',
    ],
    [
      /already has an active|both vehicles must finish/i,
      'Автомобіль у рейсі. Дочекайтеся завершення рейсу для цієї дії.',
    ],
    [/return.*rule|constraints/i, 'Маршрут порушує умови повернення або корисного пробігу.'],
    [
      /capacity|no vehicle is equipped|not feasible/i,
      'Автомобіль не підходить за оснащенням, місткістю або часом доставки.',
    ],
    [/different cities/i, 'Виберіть різні пункти відправлення та призначення.'],
    [
      /seat count|passenger count|require seats/i,
      'Перевірте кількість пасажирів і доступних місць.',
    ],
    [/weight and volume/i, 'Вкажіть додатну масу й об’єм вантажу.'],
    [
      /pickup\/delivery|time windows|insufficient time/i,
      'Перевірте вікна завантаження і термін доставки.',
    ],
    [/reported delay is already/i, 'Водій уже повідомив про затримку.'],
    [
      /earlier road snapshot/i,
      'Поточний рейс використовує попередню версію карти. Зміни будуть доступні в наступному рейсі.',
    ],
    [/duplicate|already exists/i, 'Замовлення з таким номером уже існує.'],
    [/exchange (has|is full)/i, 'Біржа заповнена. Спробуйте після наступної відправки.'],
    [
      /final return|trip has finished/i,
      'Додавання недоступне на завершеному рейсі або його фінальному перегоні.',
    ],
    [/updated fare/i, 'Ціна змінилася. Перегляньте розрахунок ще раз.'],
    [/network|fetch/i, 'Немає зв’язку із сервером. Спробуйте ще раз.'],
    [
      /usable|Invalid|choose|provide|must|unsupported|unknown|select|cannot|missing|maximum|enter |use:|exceeds/i,
      'Перевірте введені дані та обмеження рейсу.',
    ],
  ];
  return lang === 'en' ? message : pairs.find(([re]) => re.test(message))?.[1] || message;
}
const mount =
  location.pathname.match(/^\/(operator|driver|client)(?:\/|$)/)?.[0].replace(/\/$/, '') || '';
export const workspacePath = (path) => mount + path;
export async function api(url, data, signal) {
  const r = await fetch(workspacePath(url), {
    signal,
    ...(data === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }),
  });
  const result = await r.json();
  if (r.status === 401 && document.body.dataset.signedIn) location.reload();
  if (!r.ok) throw Error(errorText(result.error || String(r.status)));
  return result;
}
export function notify(msg, problem = false) {
  const n = document.createElement('div');
  n.className = 'toast' + (problem ? ' error' : '');
  n.textContent = msg;
  $('toasts').append(n);
  setTimeout(() => n.remove(), 4600);
}
export async function runAction(button, fn) {
  if (button) button.disabled = true;
  try {
    return await fn();
  } catch (e) {
    notify(e.message, true);
    return null;
  } finally {
    if (button) button.disabled = false;
  }
}
export function dialog(title, content) {
  const d = $('dialog');
  d.innerHTML = `<div class="dialog-head"><h2>${esc(title)}</h2><button class="icon-btn" type="button" aria-label="${tr('Закрити', 'Close')}" data-close>${icon('close', 18)}</button></div>${content}`;
  d.querySelector('[data-close]').onclick = () => d.close();
  if (!d.open) d.showModal();
  return d;
}
export function brand() {
  return `<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span><b>Cargo<span>Flow</span></b>`;
}
export async function boot(role, nav = []) {
  [ctx, atlas] = await Promise.all([api('/api/context'), api('/api/atlas')]);
  if (!Object.hasOwn(ctx.fx.rates, currency)) currency = 'UAH';
  document.body.dataset.role = role;
  const suffix = '?lang=' + lang;
  const links = Object.entries(ctx.ports)
    .map(
      ([id, port]) =>
        `<a href="${ctx.hosted ? '/' + id + '/' : location.protocol + '//' + location.hostname + ':' + Number(port) + '/'}${suffix}" ${id === ctx.role ? 'aria-current="page"' : ''}>${roleNames[id]}</a>`,
    )
    .join('');
  const label = role === 'technical' ? tr('Методика', 'Methodology') : roleNames[role];
  $('header').innerHTML =
    `<a href="${workspacePath('/')}${suffix}" class="wordmark" aria-label="CargoFlow">${brand()}</a><span class="role-name">${label}</span><nav aria-label="${tr('Розділи', 'Sections')}">${nav.map(([key, text]) => `<a href="#${key}">${text}</a>`).join('')}${role !== 'technical' ? `<button id="guide-open" class="text-btn" type="button">${tr('Довідка', 'Help')}</button>` : ''}</nav><div class="header-tools"><details class="role-menu"><summary aria-label="${tr('Кабінети', 'Workspaces')}">${icon('layers', 15)} <span>${tr('Кабінети', 'Workspaces')}</span></summary><div>${links}<a href="${workspacePath('/technical')}${suffix}">${tr('Методика розрахунку', 'Calculation method')}</a><a href="/presentation/">${tr('Презентація', 'Presentation (UA)')}</a></div></details><label class="lang"><span class="visually-hidden">${tr('Мова', 'Language')}</span><select id="lang">${option('uk', 'УКР', lang === 'uk')}${option('en', 'EN', lang === 'en')}</select></label><select id="currency" aria-label="${tr('Валюта', 'Currency')}">${Object.keys(
      ctx.fx.rates,
    )
      .map((c) => option(c, c, c === currency))
      .join('')}</select></div>`;
  if ($('guide-open')) $('guide-open').onclick = () => showGuide(role, tr, dialog, ctx.presentation);
  $('lang').onchange = (e) => {
    const url = new URL(location);
    url.searchParams.set('lang', e.target.value);
    location.assign(url);
  };
  $('currency').onchange = (e) => {
    currency = e.target.value;
    localStorage.setItem('cf-currency', currency);
    document.dispatchEvent(new Event('currencychange'));
  };
  $('footer').innerHTML =
    `<span>CargoFlow · ${tr('Демонстраційний сервіс', 'Demo service')}</span>${role !== 'technical' ? `<button class="text-btn" id="guide-footer">${tr('Як користуватися', 'How to use this workspace')}</button>` : ''}<a href="${workspacePath('/technical')}${suffix}">${tr('Дані, тарифи та формули', 'Data, fares and formulas')} ↗</a>`;
  if ($('guide-footer')) $('guide-footer').onclick = () => showGuide(role, tr, dialog, ctx.presentation);
  $('dialog').addEventListener('click', (e) => {
    if (e.target === $('dialog')) {
      const r = e.target.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
        e.target.close();
    }
  });
  document.title = `${label} · CargoFlow`;
}
export function showFatal(e) {
  $('app').innerHTML =
    `<div class="panel padded"><h2>${tr('Не вдалося завантажити кабінет', 'Workspace unavailable')}</h2><p>${esc(e.message)}</p><button class="btn primary" id="retry">${tr('Повторити', 'Retry')}</button></div>`;
  $('retry').onclick = () => location.reload();
}
export function hero(role, title, body, button = '') {
  return `<section class="portal-hero ${role}"><div><p class="hero-kicker"><i class="flag"></i>${roleNames[role]} · ${tr('Україна', 'Ukraine')}</p><h1>${title}</h1><p>${body}</p>${button}</div></section>`;
}
export function clockTime(iso) {
  return new Intl.DateTimeFormat(tr('uk-UA', 'en-GB'), {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Kyiv',
  }).format(new Date(iso));
}
