import { requireAccount } from '/static/account.js';
import { cargoEquipmentFields, updateHandling, handlingRequest } from '/static/registration.js';
import {
  $,
  api,
  amount,
  atlas,
  boot,
  city,
  clockTime,
  ctx,
  duration,
  esc,
  fmt,
  goods,
  hero,
  icon,
  lang,
  load,
  money,
  notify,
  option,
  orderType,
  places,
  showFatal,
  statuses,
  tr,
} from '/static/portal-ui.js';
import { DispatchMap } from '/static/osm-map.js';
let map,
  quote = null,
  bookings = [],
  selected = null,
  requestId,
  quoteVersion = 0,
  trackingVersion = 0,
  pollTimer,
  shown = '';
const titles = {
  station: tr('Трансфер із вокзалу', 'Station transfer'),
  glass: tr('Скло до Літина', 'Glass to Lityn'),
  boards: tr('Електроніка в Якушинці', 'Electronics to Yakushyntsi'),
  krakow: tr('Львів → Краків', 'Lviv → Kraków'),
};
function payload() {
  const f = $('booking-form').elements,
    type = f.type.value;
  return {
    ...handlingRequest($('booking-form')),
    a: f.a.value,
    b: f.b.value,
    kind: type === 'passengers' ? 'passenger' : type === 'service' ? 'service' : 'cargo',
    goods: type === 'service' ? 'general' : type,
    passengers: type === 'passengers' ? f.passengers.valueAsNumber : 0,
    kg: ['passengers', 'service'].includes(type) ? 0 : f.kg.valueAsNumber,
    m3: ['passengers', 'service'].includes(type) ? 0 : f.m3.valueAsNumber,
    service_hours: type === 'service' ? f.service_hours.valueAsNumber : 0,
    late: f.late.valueAsNumber,
    early: 0,
    due: f.due.valueAsNumber,
    currency: f.currency.value,
  };
}
function setType() {
  const f = $('booking-form').elements,
    t = f.type.value;
  updateHandling($('booking-form'), !['passengers', 'service'].includes(t));
  for (const name of ['kg', 'm3', 'passengers', 'service_hours']) {
    const visible =
      t === 'passengers'
        ? name === 'passengers'
        : t === 'service'
          ? name === 'service_hours'
          : ['kg', 'm3'].includes(name);
    f[name].disabled = !visible;
    f[name].closest('label').hidden = !visible;
  }
}
function invalidate() {
  quote = null;
  quoteVersion++;
  requestId = crypto.randomUUID();
  $('quote').hidden = true;
  $('client-error').textContent = '';
  selected = null;
  draw(true);
}
function useExample(id) {
  const e = ctx.examples.find((x) => x.id === id);
  const f = $('booking-form').elements;
  f.need_lift.checked = Boolean(e.lift_load_kg);
  f.need_jack.checked = Boolean(e.needs_pallet_jack);
  f.lift_load.value = e.lift_load_kg || '';
  f.a.value = e.a;
  f.b.value = e.b;
  f.type.value = e.goods;
  f.passengers.value = e.passengers || 2;
  f.kg.value = e.kg || 100;
  f.m3.value = e.m3 || 1;
  if (e.currency) f.currency.value = e.currency;
  setType();
  invalidate();
}
function draw(fit = false) {
  let legs = [],
    stops = [],
    pos = null;
  const b = bookings.find((x) => x.order.id === selected);
  if (b) {
    const o = b.order;
    stops = [o.a, o.b];
    legs = b.legs || [];
    pos = b.position;
  } else {
    const f = $('booking-form').elements;
    stops = [f.a.value, f.b.value];
    legs =
      quote?.legs ||
      (atlas.roads[stops.join('|')]
        ? [{ from: stops[0], to: stops[1], type: payload().kind }]
        : []);
  }
  const key = JSON.stringify([stops, legs.map((x) => [x.from, x.to, x.type])]);
  if (key !== shown || fit) {
    map.setPlan(legs, stops);
    map.fit(true);
    shown = key;
  }
  map.setPositions(pos ? [pos] : [], pos?.vehicle_id);
}
function renderQuote() {
  if (!quote) return;
  const o = quote.order;
  $('quote').hidden = false;
  $('quote').innerHTML =
    `<div class="between"><strong>${tr('Вартість замовлення', 'Booking price')}</strong><b>${amount(o.amount, o.currency, 2)}</b></div><p>${esc(city(o.a))} → ${esc(city(o.b))}</p><p class="sub">${fmt(quote.km, 1)} ${tr('км дорогами OSM', 'km by OSM roads')} · ${orderType(o)} · ${load(o)}<br>${tr('Сумісні авто', 'Compatible vehicles')} · ${(quote.vehicle_models || quote.vehicles).map(esc).join(', ')}</p><button id="book" class="btn primary">${tr('Підтвердити замовлення', 'Confirm booking')} ${icon('arrow', 14)}</button>`;
  $('book').onclick = book;
}
async function preview(e) {
  e?.preventDefault();
  if (!$('booking-form').reportValidity()) return;
  const version = ++quoteVersion;
  $('client-error').textContent = '';
  $('preview').disabled = true;
  try {
    const result = await api('/api/client/quote', payload());
    if (version !== quoteVersion) return;
    quote = result;
    selected = null;
    renderQuote();
    draw(true);
  } catch (e) {
    $('client-error').textContent = e.message;
  } finally {
    $('preview').disabled = false;
  }
}
async function book() {
  const b = $('book');
  b.disabled = true;
  try {
    const r = await api('/api/client/book', {
      ...payload(),
      accepted_amount: quote.order.amount,
      request_id: requestId,
    });
    selected = r.id;
    quote = null;
    $('quote').hidden = true;
    requestId = crypto.randomUUID();
    await refresh();
    notify(tr('На біржі водіїв', 'Posted to the driver order board') + ' · ' + r.id);
    $('tracking').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) {
    $('client-error').textContent = e.message;
  } finally {
    b.disabled = false;
  }
}
function renderTracking() {
  const b = bookings.find((x) => x.order.id === selected);
  $('bookings').innerHTML =
    bookings
      .map(
        (x) =>
          `<button class="booking ${x.order.id === selected ? 'selected' : ''}" data-booking="${esc(x.order.id)}"><div class="between"><strong>${esc(x.order.id)}</strong><span class="status ${x.status}">${statuses[x.status]}</span></div><div>${esc(city(x.order.a))} → ${esc(city(x.order.b))}</div><small>${orderType(x.order)} · ${amount(x.order.amount, x.order.currency, 2)}</small></button>`,
      )
      .join('') ||
    `<p class="empty">${tr('Після підтвердження тут з’являться номер замовлення, водій та час прибуття.', 'After confirmation, your booking reference, driver and arrival estimate appear here.')}</p>`;
  $('bookings')
    .querySelectorAll('button')
    .forEach(
      (el) =>
        (el.onclick = async () => {
          selected = el.dataset.booking;
          renderTracking();
          draw(true);
        }),
    );
  $('track-info').innerHTML = b
    ? `<div class="between"><h3>${esc(b.order.id)}</h3><span class="chip green">${statuses[b.status]}</span></div><div class="stepper">${[tr('Створено', 'Booked'), tr('Прийнято', 'Accepted'), tr('Доставлено', 'Delivered'), tr('Оплачено', 'Paid')].map((s, i) => `<span class="${i <= { available: 0, reserved: 1, completed: 3 }[b.status] ? 'done' : ''}">${s}</span>`).join('')}</div>${b.driver ? `<p>${esc(b.driver_name?.[lang] || ctx.drivers[b.driver]?.[lang] || b.driver)} · ${esc(b.vehicle_name || b.vehicle)}${b.plate ? ' · ' + esc(b.plate) : ''}<br>${tr('До доставки', 'Delivery in')} <strong>${duration(b.remaining)}</strong>${b.late ? ' · ' + tr('очікується запізнення', 'running late') : ''}</p>` : ''}${b.paid_at ? `<p class="positive">${tr('Демонстраційний платіж', 'Simulated payment')} ${amount(b.order.amount, b.order.currency, 2)} · ${clockTime(b.paid_at)}</p>` : ''}`
    : `<p class="sub">${tr('Виберіть замовлення, щоб побачити його стан на карті.', 'Select a booking to track its progress on the map.')}</p>`;
}
async function refresh() {
  const ticket = ++trackingVersion;
  const r = await api('/api/client');
  if (ticket !== trackingVersion) return;
  bookings = r.bookings;
  if (!bookings.find((x) => x.order.id === selected) && selected) selected = null;
  renderTracking();
  draw();
}
async function poll() {
  try {
    await refresh();
    $('sync').textContent = tr('Дані оновлено', 'Connected');
  } catch (e) {
    $('sync').textContent = tr('Відновлюємо зв’язок…', 'Reconnecting…');
  }
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 2300);
}
async function init() {
  await boot('client', [
    ['new', tr('Нове замовлення', 'New booking')],
    ['tracking', tr('Відстеження', 'Tracking')],
  ]);
  if (!(await requireAccount('client'))) return;
  $('app').innerHTML =
    hero(
      'client',
      tr('Замовити перевезення', 'Book a delivery'),
      tr(
        'Оберіть точки на карті, перевірте ціну й відстежуйте замовлення до доставки.',
        'Choose your stops, review the fare and follow the delivery.',
      ),
    ) +
    `<div class="section-head"><div><h2 id="new">${tr('Параметри замовлення', 'Booking details')}</h2></div><span class="demo">${tr('Демо · без списання коштів', 'Demo · no charge')}</span></div><div class="client-layout"><section class="panel padded flow"><h3>${tr('Приклади перевезень', 'Example deliveries')}</h3><div class="example-buttons">${ctx.examples.map((x) => `<button class="btn light sm" data-example="${x.id}">${titles[x.id]}</button>`).join('')}</div><div class="divider"></div><form id="booking-form" class="flow"><div class="form-grid"><label class="field full">${tr('Пункт відправлення', 'Pickup point')}<select name="a">${places('VinnytsiaStation')}</select></label><label class="field full">${tr('Пункт призначення', 'Delivery point')}<select name="b">${places('Stryzhavka')}</select></label><label class="field">${tr('Що перевозимо', 'Transport type')}<select name="type">${Object.entries(
      goods,
    )
      .map(([k, n]) => option(k, n, k === 'passengers'))
      .join(
        '',
      )}</select></label><label class="field">${tr('Валюта замовлення', 'Booking currency')}<select name="currency">${Object.keys(
      ctx.fx.rates,
    )
      .map((k) => option(k, k, k === 'UAH'))
      .join(
        '',
      )}</select></label><label class="field">${tr('Пасажирів', 'Passengers')}<input type="number" name="passengers" min="1" max="64" value="4" required></label><label class="field">${tr('Маса, кг', 'Weight, kg')}<input type="number" name="kg" min="0.01" step="any" value="120" required></label><label class="field">${tr('Об’єм, м³', 'Volume, m³')}<input type="number" name="m3" min="0.01" step="any" value="1.2" required></label><label class="field">${tr('Робота електрика, год', 'Electrician hours')}<input type="number" name="service_hours" min=".1" step=".1" value="2" required></label><label class="field">${tr('Забрати до, год від виїзду', 'Pickup by, hours from departure')}<input type="number" step="any" min="0" name="late" value="48" required></label><label class="field">${tr('Доставити до, год від виїзду', 'Deliver by, hours from departure')}<input type="number" step="any" min=".1" name="due" value="96" required></label></div>${cargoEquipmentFields()}<button id="preview" class="btn dark" type="submit">${tr('Розрахувати вартість', 'Get a quote')} ${icon('arrow', 14)}</button></form><div id="quote" class="callout" hidden></div><p id="client-error" class="form-error" role="alert"></p></section><div class="stack"><section class="map-panel panel client-map"><div class="panel-head"><h3>${tr('Карта перевезення', 'Delivery map')}</h3><span class="sub">${tr('Вибрані точки OSM', 'Selected OSM stops')}</span></div><div id="map" class="cf-map"></div><div class="map-foot">${tr('Натисніть на точку, щоб вибрати місце відправлення чи доставки або відкрити OpenStreetMap.', 'Select a point to set the pickup or destination, or open its OpenStreetMap record.')}</div></section><section id="tracking" class="panel padded"><div class="between"><h2>${tr('Мої замовлення', 'My bookings')}</h2><span class="sub" id="sync"></span></div><p class="sub">${ctx.presentation ? tr('Замовлення з цього браузера.', 'Bookings placed in this browser.') : tr('Замовлення вашого акаунту.', 'Bookings placed with your account.')}</p><div id="track-info"></div><div class="flow" id="bookings"></div></section></div></div>`;
  map = new DispatchMap('map', {
    compact: true,
    scope: 'europe',
    onPickStop: (field, id) => {
      const form = $('booking-form').elements;
      if (form[field === 'a' ? 'b' : 'a'].value === id) {
        notify(tr('Виберіть два різні пункти.', 'Choose two different stops.'), true);
        return;
      }
      form[field].value = id;
      invalidate();
      renderTracking();
      notify(tr('Точку оновлено.', 'Stop updated.'));
    },
  });
  $('booking-form').onsubmit = preview;
  $('booking-form').oninput = () => {
    setType();
    invalidate();
  };
  document
    .querySelectorAll('[data-example]')
    .forEach((b) => (b.onclick = () => useExample(b.dataset.example)));
  setType();
  invalidate();
  await refresh();
  if (bookings.length) {
    selected = bookings[0].order.id;
    renderTracking();
    draw(true);
  }
  document.addEventListener('currencychange', () => {
    if (quote) renderQuote();
    renderTracking();
  });
  $('app').removeAttribute('aria-busy');
  pollTimer = setTimeout(poll, 1800);
  window.addEventListener('pagehide', () => clearTimeout(pollTimer));
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) poll();
  });
}
init().catch(showFatal);
