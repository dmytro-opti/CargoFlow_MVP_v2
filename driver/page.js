import { registerFleet } from '/static/registration.js';
import {
  $,
  amount,
  api,
  atlas,
  boot,
  city,
  ctx,
  dialog,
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
  phases,
  runAction,
  showFatal,
  situations,
  statuses,
  tr,
  vehicleName,
} from '/static/portal-ui.js';
import { DispatchMap } from '/static/osm-map.js';

let driverId = localStorage.getItem('cf-driver') || 'nataliia';
let previewOrder = null;
let state,
  map,
  preview = 0,
  mapKey = '',
  recKey = '',
  sequence = 0,
  refreshTimer,
  searchTimer,
  bookingPage = 0,
  bookingSearch = '',
  lastBookingQuery = '',
  bookingSignature = '',
  lastOffers = 0;
function routeNames(orders) {
  return orders.map((o) => `${city(o.a)} → ${city(o.b)}`).join(' · ');
}
function showVehicle() {
  const v = state.vehicle;
  const choices = state.fleet.filter((x) => v || (!x.driver && !x.busy));
  const d = dialog(
    tr('Автомобіль водія', 'Driver’s vehicle'),
    `<p>${esc(ctx.drivers[driverId][lang])}${v ? ' · ' + esc(vehicleName(v)) + ' · ' + esc(v.plate) : ''}</p><p class="hint">${v ? tr('Вільні водії можуть обмінятися авто. Закріплений рейс має завершитися до обміну.', 'Idle drivers can exchange vehicles after their trips finish.') : tr('Виберіть незакріплене авто або додайте його через реєстрацію.', 'Choose an unassigned vehicle or add one through Registration.')}</p><form id="vehicle-choice" class="flow"><label class="field">${tr('Виберіть авто', 'Select vehicle')}<select name="vehicle" ${choices.length ? '' : 'disabled'}>${choices.map((x) => `<option value="${esc(x.id)}" ${v?.id === x.id ? 'selected' : ''} ${v?.id !== x.id && (state.trip || x.busy) ? 'disabled' : ''}>${esc(vehicleName(x))} · ${esc(x.plate)}</option>`).join('') || option('', tr('Немає вільних авто', 'No unassigned vehicles'))}</select></label><button class="btn primary" ${choices.length ? '' : 'disabled'}>${tr('Підтвердити авто', 'Confirm vehicle')}</button><p class="form-error" role="alert"></p></form>`,
  );
  const form = $('vehicle-choice');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/driver/vehicle', {
        driver: driverId,
        vehicle_id: form.elements.vehicle.value,
      });
      d.close();
      await refresh(true);
    } catch (e) {
      form.querySelector('.form-error').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
}
function showReport() {
  const trip = state.trip;
  if (!trip) return;
  const d = dialog(
    tr('Повідомити про затримку', 'Report a delay'),
    `<form id="report" class="flow"><div class="form-grid"><label class="field">${tr('Подія', 'Event')}<select name="kind">${['congestion', 'roadworks', 'rain'].map((k) => option(k, situations[k])).join('')}</select></label><label class="field">${tr('Тривалість, хв', 'Minutes')}<input name="minutes" type="number" min="1" max="180" step="1" required value="20"></label></div><p class="hint">${tr('У симуляції автомобіль зачекає в поточній точці. Диспетчер і клієнт отримають новий прогноз прибуття.', 'The simulated vehicle waits at its current position. Arrival estimates update for the operator and client.')}</p><button class="btn primary">${tr('Додати затримку', 'Add delay')}</button><p class="form-error" role="alert"></p></form>`,
  );
  const form = $('report');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const b = form.querySelector('button');
    b.disabled = true;
    try {
      await api('/api/driver/report', {
        driver: driverId,
        trip_id: trip.id,
        kind: form.elements.kind.value,
        minutes: form.elements.minutes.valueAsNumber,
      });
      d.close();
      await refresh(true);
    } catch (err) {
      form.querySelector('.form-error').textContent = err.message;
    } finally {
      b.disabled = false;
    }
  };
}
function renderTrip() {
  const v = state.vehicle,
    p = state.position,
    t = state.trip;
  document.body.dataset.shift = t ? 'active' : 'idle';
  if (!v) {
    $('driver-data').textContent = tr('Автомобіль ще не призначено', 'No vehicle assigned yet');
    $('equipment').textContent = '—';
    $('trip-heading').textContent = tr('Мій рейс', 'My trip');
    $('current').textContent = tr(
      'Натисніть «Змінити авто», щоб обрати вільний автомобіль.',
      'Use Change vehicle to choose an unassigned vehicle.',
    );
    $('receipts').textContent = money(state.received.revenue);
    return;
  }
  $('driver-data').innerHTML =
    `<strong>${esc(vehicleName(v))}</strong> · ${esc(v.plate)}<br><span class="sub">${esc(city(v.base))} · ${fmt(v.kg)} ${tr('кг', 'kg')} · ${fmt(v.m3, 1)} м³ · ${v.seats} ${tr('пас. місць', 'passenger seats')}</span>`;
  $('equipment').textContent = [
    ...v.goods.map((g) => goods[g]),
    v.tail_lift_kg
      ? tr('Гідроборт', 'Tail lift') + ' ' + fmt(v.tail_lift_kg) + ' ' + tr('кг', 'kg')
      : '',
    v.pallet_jack ? tr('Рокла', 'Pallet truck') : '',
  ]
    .filter(Boolean)
    .join(' · ');
  $('receipts').textContent =
    money(state.received.revenue) +
    ' · ' +
    fmt(state.received.deliveries) +
    ' ' +
    tr('оплачених замовлень', 'orders paid');
  $('trip-heading').textContent = tr('Мій рейс', 'My trip');
  if (!t) {
    $('current').innerHTML =
      `<h3>${tr('Готові до відправлення', 'Ready for dispatch')}</h3><p class="muted">${tr('Оберіть рейс серед доступних нижче. На карті можна переглянути його зупинки.', 'Choose an available trip below and preview its stops on the map.')}</p><span class="chip">${esc(city(v.base))}</span>`;
    return;
  }
  const next = t.route.events.find((e) => e.type === 'delivered' && !p.completed.includes(e.id));
  $('current').innerHTML =
    `<div class="between"><span class="chip green">${phases[p.phase] || esc(p.phase)}</span><span class="sub">${fmt(p.progress)}%</span></div><h3 style="margin-top:12px">${tr('Далі', 'Next')} · ${esc(city(p.next_city))}</h3><div class="progress"><i style="width:${p.progress}%"></i></div><div class="route-kpis"><span>${duration(p.remaining)} ${tr('до завершення', 'remaining')}</span><span>${fmt(p.driven, 1)} / ${fmt(t.route.km, 1)} ${tr('км', 'km')}</span></div><ol class="rowlist">${t.orders.map((o) => `<li><div><strong>${esc(city(o.a))} → ${esc(city(o.b))}</strong><div class="sub">${esc(o.id)} · ${orderType(o)} · ${load(o)}</div></div>${p.completed.includes(o.id) ? icon('check', 16) : ''}</li>`).join('')}</ol>${p.incident ? `<p class="callout">${situations[p.incident.kind]} · ${duration(p.incident.end - p.elapsed)} ${tr('очікування', 'wait')}</p>` : ''}${next ? `<p class="hint">${tr('До наступної доставки', 'Next delivery in')} ${duration(Math.max(0, next.end - p.elapsed))}</p>` : ''}`;
}
function renderBookings(force = false) {
  const page = state.bookings;
  if (!page) return;
  const signature = JSON.stringify([driverId, state.trip?.id, page]);
  if (!force && signature === bookingSignature) return;
  bookingSignature = signature;
  const reasons = {
    equipment: tr(
      'Потрібне інше авто за типом, місткістю або оснащенням.',
      'This load needs a different vehicle type, capacity or equipment.',
    ),
    no_vehicle: tr(
      'Спочатку оберіть авто для своєї зміни.',
      'Choose a vehicle for your shift first.',
    ),
    current_trip: tr(
      'Зупинка не підходить до решти поточного рейсу.',
      'This stop does not fit the remaining trip.',
    ),
    route: tr(
      'Авто не вкладається у строки або запас ходу.',
      'The trip exceeds the time window or driving range.',
    ),
    paused: tr('Диспетчер призупинив це джерело.', 'The operator paused this source.'),
  };
  $('client-booking-list').innerHTML =
    page.items
      .map((entry) => {
        const o = entry.order;
        const driver = state.drivers[entry.driver]?.[lang];
        return `<article class="route-card" data-client-id="${esc(o.id)}">
      <div class="between"><strong>${esc(o.id)}</strong><span class="status ${esc(entry.status)}">${statuses[entry.status]}</span></div>
      <h4>${esc(city(o.a))} → ${esc(city(o.b))}</h4>
      <p class="sub">${orderType(o)} · ${load(o)} · ${amount(o.amount, o.currency, 2)}</p>
      ${driver ? `<p class="sub">${tr('Водій', 'Driver')} · ${esc(driver)}</p>` : ''}
      ${entry.action ? `<p class="sub">${tr('Очікуваний прибуток', 'Expected profit')} · <strong>${money(entry.profit, 2)}</strong></p><button class="btn primary sm" data-claim="${esc(o.id)}">${entry.action === 'add' ? tr('Додати до рейсу', 'Add to trip') : tr('Прийняти замовлення', 'Accept booking')}</button>` : ''}
      ${entry.reason ? `<p class="hint">${reasons[entry.reason]}</p>` : ''}
    </article>`;
      })
      .join('') ||
    `<p class="empty">${bookingSearch ? tr('За цим номером замовлень немає.', 'No booking matches this reference.') : tr('Тут з’являться підтверджені замовлення клієнтів.', 'Confirmed client bookings will appear here.')}</p>`;
  $('bookings-prev').hidden = !page.page;
  $('bookings-next').hidden = !page.has_more;
}
async function claimBooking(button) {
  const entry = state.bookings.items.find((row) => row.order.id === button.dataset.claim);
  if (!entry?.action) return;
  const driver = driverId,
    trip = state.trip;
  await runAction(button, async () => {
    try {
      if (entry.action === 'add') {
        await api('/api/driver/accept', {
          driver,
          trip_id: trip.id,
          order_id: entry.order.id,
          slot: entry.slot,
        });
      } else {
        await api('/api/driver/start', { driver, order_ids: [entry.order.id] });
      }
      notify(tr('Замовлення в рейсі', 'Booking accepted') + ' · ' + entry.order.id);
    } finally {
      await refresh(true);
    }
  });
}
function renderOffers() {
  const t = state.trip,
    offers = state.offers || [];
  $('offers-title').textContent = t
    ? tr('Попутні замовлення', 'Along-route orders')
    : tr('Доступні рейси', 'Available trips');
  $('offers-note').textContent = t
    ? tr(
        'Враховано місце на борту, поточну дорогу та строки вже прийнятих замовлень.',
        'Offers respect the vehicle, remaining road and all committed deadlines.',
      )
    : tr(
        'Прибуток після витрат. Оберіть рейс, щоб переглянути зупинки.',
        'Profit after costs. Select a trip to preview its stops.',
      );
  $('offers').innerHTML =
    offers
      .map((r, i) => {
        const o = t ? r.order : r.stops[0];
        return `<article class="route-card ${preview === i ? 'selected' : ''}"><div class="between"><span class="chip">${t ? tr('Додаткова зупинка', 'Extra stop') : r.stops.length + ' ' + tr('замовл.', 'orders')}</span><b class="positive">+${money(r.profit)}</b></div><h4>${esc(t ? city(o.a) + ' → ' + city(o.b) : routeNames(r.stops))}</h4><p class="sub">${t ? esc(o.id) + ' · ' + orderType(o) + ' · ' + load(o) : r.stops.map((o) => esc(o.id) + ' · ' + orderType(o)).join(' / ')}</p><div class="route-kpis"><span>${t ? 'Δ ' : ''}${fmt(r.km, 1)} ${tr('км', 'km')}</span><span>${t ? 'Δ ' : ''}${duration(r.hours)}</span>${t ? `<span>${tr('Після', 'After')} ${esc(city(r.after))}</span>` : ''}</div><div class="actions"><button class="btn light sm" data-preview="${i}">${tr('На карті', 'View on map')}</button><button class="btn primary sm" data-take="${i}">${t ? tr('Додати зупинку', 'Add stop') : tr('Прийняти рейс', 'Accept trip')} ${icon('arrow', 13)}</button></div></article>`;
      })
      .join('') ||
    `<p class="empty">${t ? tr('Зараз немає прибуткової зупинки поруч, яка вкладається у строки. Перевіримо нові замовлення автоматично.', 'No nearby profitable stop currently fits the deadlines. New orders will be checked automatically.') : tr('Сумісних замовлень поки немає.', 'No compatible orders available yet.')}</p>`;
  $('offers')
    .querySelectorAll('[data-preview]')
    .forEach(
      (b) =>
        (b.onclick = () => {
          preview = +b.dataset.preview;
          previewOrder = t ? offers[preview].order.id : null;
          renderOffers();
          drawMap(true);
          $('driver-map').scrollIntoView({ block: 'center', behavior: 'smooth' });
        }),
    );
  $('offers')
    .querySelectorAll('[data-take]')
    .forEach(
      (b) =>
        (b.onclick = () =>
          runAction(b, async () => {
            const r = offers[+b.dataset.take];
            if (t)
              await api('/api/driver/accept', {
                driver: driverId,
                trip_id: t.id,
                order_id: r.order.id,
                slot: r.slot,
              });
            else await api('/api/driver/start', { driver: driverId, order_ids: r.order_ids });
            previewOrder = null;
            preview = 0;
            mapKey = '';
            await refresh(true);
            notify(
              t
                ? tr('Зупинку додано до рейсу.', 'Stop added to your trip.')
                : tr('Рейс прийнято.', 'Trip accepted.'),
            );
          })),
    );
}
function drawMap(fit = false) {
  const t = state.trip,
    r = state.offers?.[preview];
  let segments = t ? t.route.events.filter((e) => e.km) : r?.legs || [];
  let stops = t
    ? t.orders.flatMap((o) => [o.a, o.b])
    : r?.stops.flatMap((o) => [o.a, o.b]) || (state.vehicle ? [state.vehicle.base] : []);
  if (t && r && r.order.id === previewOrder) {
    segments = r.preview_legs || segments;
    stops = [...stops, r.order.a, r.order.b];
  }
  const key = JSON.stringify([driverId, segments.map((s) => [s.from, s.to, s.type]), stops]);
  if (key !== mapKey || fit) {
    map.setPlan(segments, stops);
    if (key !== mapKey || fit) map.fit(true);
    mapKey = key;
  }
  map.setPositions(state.position ? [state.position] : [], state.vehicle?.id);
  $('follow').hidden = !t;
  $('report-open').hidden = !t;
}
async function refresh(force = false) {
  const ticket = ++sequence,
    query = new URLSearchParams({
      driver: driverId,
      booking: bookingSearch,
      booking_page: bookingPage,
    }),
    bookingKey = query.toString(),
    withOffers = force || bookingKey !== lastBookingQuery || Date.now() - lastOffers > 4800;
  query.set('offers', withOffers ? '1' : '0');
  const data = await api('/api/driver?' + query);
  if (ticket !== sequence) return;
  ctx.drivers = data.drivers || ctx.drivers;
  if (
    $('driver-select').options.length !== Object.keys(ctx.drivers).length ||
    $('driver-select').value !== driverId
  ) {
    $('driver-select').innerHTML = Object.entries(ctx.drivers)
      .map(([k, n]) => option(k, n[lang], k === driverId))
      .join('');
  }
  const changedTrip = data.trip?.id !== state?.trip?.id;
  if (changedTrip && !withOffers) return refresh(true);
  data.offers = data.offers || (changedTrip ? [] : state?.offers || []);
  data.bookings ??= state?.bookings;
  state = data;
  if (withOffers) {
    lastOffers = Date.now();
    lastBookingQuery = bookingKey;
  }
  if (changedTrip) {
    preview = 0;
    previewOrder = null;
  }
  if (previewOrder && data.trip) {
    const idx = data.offers.findIndex((x) => x.order.id === previewOrder);
    if (idx < 0) previewOrder = null;
    else preview = idx;
  }
  if (preview >= data.offers.length) preview = 0;
  renderTrip();
  renderBookings(force);
  const sig = JSON.stringify([
    data.offers.map((r) => [r.order_ids || r.order.id, r.profit, r.slot]),
    data.trip?.id,
  ]);
  if (force || sig !== recKey) {
    recKey = sig;
    renderOffers();
  }
  drawMap();
  $('connection').textContent = tr('Зв’язок із диспетчером', 'Connected to dispatch');
}
async function loop() {
  try {
    await refresh();
  } catch (e) {
    $('connection').textContent = tr('Відновлюємо зв’язок…', 'Reconnecting…');
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(loop, 1800);
}
async function init() {
  await boot('driver', [
    ['shift', tr('Моя зміна', 'My shift')],
    ['choices', tr('Пропозиції', 'Offers')],
  ]);
  if (!ctx.drivers[driverId]) driverId = 'nataliia';
  $('app').innerHTML =
    hero(
      'driver',
      tr('Моя зміна', 'My shift'),
      tr(
        'Рейс, автомобіль і попутні замовлення в одному місці.',
        'Your vehicle, trip and along-route orders.',
      ),
    ) +
    `<section class="role-banner" id="shift"><label class="field">${tr('Профіль водія', 'Driver profile')}<select id="driver-select">${Object.entries(
      ctx.drivers,
    )
      .map(([id, n]) => option(id, n[lang], driverId === id))
      .join(
        '',
      )}</select></label><div id="driver-data"></div><button id="driver-register" class="text-btn">${tr('Реєстрація', 'Registration')}</button><button id="change-car" class="btn light sm">${tr('Змінити авто', 'Change vehicle')}</button><div class="right"><span class="dot"></span><span id="connection" class="sub"></span></div></section><div class="layout"><section class="map-panel panel" id="driver-map"><div class="panel-head"><h3>${tr('Маршрут і зупинки', 'Route and stops')}</h3><button id="follow" class="text-btn">${icon('target', 14)} ${tr('Моє авто', 'My vehicle')}</button></div><div class="cf-map" id="map"></div><div class="map-foot"><span><i class="legend"></i>${tr('Замовлення', 'Delivery')}</span><span><i class="legend empty-road"></i>${tr('Порожній перегін', 'Empty travel')}</span></div></section><aside class="panel"><div class="panel-head"><h3 id="trip-heading"></h3><button class="text-btn" id="report-open">${tr('Затримка', 'Report delay')}</button></div><div class="padded" id="current"></div></aside></div><section id="choices"><div class="section-head"><h2>${tr('Замовлення клієнтів', 'Client bookings')}</h2><input class="control" id="booking-search" type="search" maxlength="48" aria-label="${tr('Номер замовлення клієнта', 'Client booking reference')}" placeholder="${tr('Знайти за номером CF-…', 'Find by CF-… reference')}"></div><div class="offer-grid" id="client-booking-list"></div><div class="actions"><button id="bookings-prev" class="text-btn" hidden>${tr('Назад', 'Previous')}</button><button id="bookings-next" class="text-btn" hidden>${tr('Далі', 'Next')}</button></div><div class="section-head"><div><h2 id="offers-title"></h2><p class="sub" id="offers-note"></p></div></div><div id="offers" class="offer-grid"></div></section><details class="panel padded" style="margin-top:16px"><summary>${tr('Оснащення та умови рейсу', 'Equipment and trip conditions')}</summary><p id="equipment"></p><strong>${tr('Надходження за мої доставки', 'Payments for my deliveries')}</strong><p id="receipts"></p><p class="hint">${tr('Треки й затори симулюються. Ціни та надходження демонстраційні.', 'Tracks, traffic and payments are simulated.')}</p></details>`;
  map = new DispatchMap('map', { compact: true });
  $('client-booking-list').onclick = (e) => {
    const b = e.target.closest('[data-claim]');
    if (b) claimBooking(b);
  };
  $('booking-search').oninput = (e) => {
    bookingSearch = e.target.value.trim();
    bookingPage = 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => refresh(true).catch((err) => notify(err.message, true)), 200);
  };
  for (const [id, step] of [
    ['bookings-prev', -1],
    ['bookings-next', 1],
  ]) {
    $(id).onclick = () =>
      runAction($(id), async () => {
        bookingPage = Math.max(0, state.bookings.page + step);
        await refresh(true);
      });
  }
  $('driver-select').onchange = async (e) => {
    driverId = e.target.value;
    localStorage.setItem('cf-driver', driverId);
    preview = 0;
    previewOrder = null;
    await refresh(true);
  };
  $('driver-register').onclick = () =>
    registerFleet(async (result) => {
      if (result.driver_id) {
        driverId = result.driver_id;
        localStorage.setItem('cf-driver', driverId);
      }
      preview = 0;
      previewOrder = null;
      await refresh(true);
      notify(tr('Реєстрацію збережено.', 'Registration saved.'));
    });
  $('change-car').onclick = showVehicle;
  $('report-open').onclick = showReport;
  $('follow').onclick = () => {
    previewOrder = null;
    drawMap();
    map.follow(state.vehicle.id);
  };
  document.addEventListener('currencychange', () => {
    renderTrip();
    renderOffers();
    renderBookings(true);
  });
  await refresh(true);
  $('app').removeAttribute('aria-busy');
  refreshTimer = setTimeout(loop, 1500);
  window.addEventListener('pagehide', () => {
    clearTimeout(searchTimer);
    clearTimeout(refreshTimer);
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      lastOffers = 0;
      loop();
    }
  });
}
init().catch(showFatal);
