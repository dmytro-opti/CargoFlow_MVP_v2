import { workspacePath } from '/static/portal-ui.js';
import { registerFleet } from '/static/registration.js';
import {
  $,
  api,
  atlas,
  boot,
  city,
  clockTime,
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
  orderOrigin,
  orderOriginBadge,
  orderType,
  phases,
  runAction,
  showFatal,
  sources,
  statuses,
  tr,
  vehicleName,
} from '/static/portal-ui.js';
import { DispatchMap } from '/static/osm-map.js';
import {
  fleetConfig,
  fxDialog,
  newOrder,
  roadDialog,
  routeDialog,
  scenarioDialog,
} from './forms.js';
let state,
  vehicles = [],
  network,
  map,
  selected = 'VAN',
  scope = 'ukraine',
  routeIndex = 0,
  results = {},
  allFleet = false,
  take = 8;
let scenario = {
  price: 1.6,
  return_base: true,
  toll_factor: 1,
  border_factor: 1,
  min_useful: 0,
  require_backhaul: false,
  traffic: 'typical',
};
let plansController,
  netVersion = 0,
  syncing = false,
  syncAgain = false,
  stream,
  fallbackTimer,
  mapSignature = '',
  revision = 0;
const domestic = (o) => atlas.places[o.a]?.country === 'UA' && atlas.places[o.b]?.country === 'UA';
const inScope = (o) => scope === 'europe' || domestic(o);
const available = () =>
  state.orders.filter(
    (o) =>
      o.status === 'available' &&
      inScope(o) &&
      state.settings.sources.find((s) => s.id === o.source)?.enabled,
  );
const trip = () => state.trips.find((t) => t.vehicle_id === selected);
const vehicle = () => vehicles.find((v) => v.id === selected);
function titleRoute(r) {
  const byId = new Map(state.orders.map((o) => [o.id, o]));
  return r.orders
    .map((id) => {
      const o = byId.get(id);
      return o ? `${city(o.a)} → ${city(o.b)}` : id;
    })
    .join(' · ');
}
function route() {
  return trip()?.route || results[selected]?.routes[routeIndex];
}
function drawMap(force = false) {
  const r = route(),
    t = trip();
  const legs = r?.events.filter((e) => e.km) || [];
  const stops = legs.flatMap((e) => [e.from, e.to]);
  const key = JSON.stringify([
    selected,
    r?.orders,
    r?.hours,
    scope,
    state.trips.map((t) => [t.id, t.route.orders]),
  ]);
  if (force || key !== mapSignature) {
    map.setPlan(
      legs,
      stops,
      state.trips.filter((x) => x.id !== t?.id),
    );
    mapSignature = key;
  }
  map.setPositions(state.positions, selected);
}
function metrics() {
  const availableCount = available().length;
  $('m-orders').textContent = fmt(availableCount);
  $('m-drivers').textContent = `${state.positions.length} / ${vehicles.length}`;
  $('m-revenue').textContent = money(state.ledger.revenue);
  $('m-paid').textContent =
    tr('Оплачено доставок', 'Deliveries paid') + ' · ' + fmt(state.ledger.deliveries);
  $('m-profit').textContent = route() ? money(route().profit) : '—';
}
function renderFleet() {
  const pool = allFleet ? vehicles : vehicles.slice(0, 4);
  $('fleet-cards').innerHTML = pool
    .map((v) => {
      const p = state.positions.find((x) => x.vehicle_id === v.id);
      const name = ctx.drivers[v.driver]?.[lang] || tr('Без водія', 'Unassigned');
      return `<button class="driver-card ${v.id === selected ? 'selected' : ''}" data-driver="${v.id}"><span class="row"><span class="driver-avatar">${esc(
        name
          .split(' ')
          .map((s) => s[0])
          .join(''),
      )}</span><span><strong>${esc(name)}</strong><small>${esc(vehicleName(v))} · ${esc(v.id)}</small></span></span><div class="progress"><i style="width:${p?.progress || 0}%"></i></div><span class="sub">${p ? `${phases[p.phase]} · ${esc(city(p.next_city))}` : `${tr('На базі', 'At base')} · ${esc(city(v.base))}`}</span><small>${fmt(v.kg)} ${tr('кг', 'kg')} · ${v.seats} ${tr('пас. місць', 'seats')}</small></button>`;
    })
    .join('');
  $('fleet-cards')
    .querySelectorAll('button')
    .forEach((b) => (b.onclick = () => selectVehicle(b.dataset.driver, true)));
  $('more-fleet').textContent = allFleet
    ? tr('Згорнути', 'Show less')
    : tr(`Показати всі ${vehicles.length} авто`, `Show all ${vehicles.length} vehicles`);
}
function renderDispatch() {
  const v = vehicle(),
    t = trip(),
    p = state.positions.find((p) => p.vehicle_id === selected);
  $('vehicle-meta').textContent =
    `${city(v.base)} · ${fmt(v.kg)} ${tr('кг', 'kg')} · ${fmt(v.m3, 1)} м³ · ${v.seats} ${tr('пас. місць', 'passenger seats')}`;
  if (t) {
    const actual = t.route;
    $('recommendations').innerHTML =
      `<div class="active-trip-box"><span class="chip green">${phases[p?.phase] || tr('У рейсі', 'On trip')}</span><h3 style="margin-top:9px">${tr('Далі', 'Next')} · ${esc(city(p?.next_city || v.base))}</h3><div class="progress"><i style="width:${p?.progress || 0}%"></i></div><p class="sub">${duration(p?.remaining ?? actual.hours)} ${tr('до завершення', 'remaining')} · ${fmt(actual.km, 1)} ${tr('км', 'km')}</p><ul class="rowlist">${t.orders.map((o) => `<li><div><b>${esc(o.id)}</b> · ${esc(city(o.a))} → ${esc(city(o.b))}<small class="sub"> · ${orderType(o)}</small></div>${p?.completed.includes(o.id) ? icon('check', 16) : ''}</li>`).join('')}</ul><div class="actions" style="margin-top:10px"><button class="btn light sm" id="trip-costs">${tr('Економіка рейсу', 'Trip economics')}</button><button class="text-btn" id="follow">${icon('target', 14)} ${tr('Знайти на карті', 'Locate vehicle')}</button></div></div>`;
    $('trip-costs').onclick = () => routeDialog(actual, null);
    $('follow').onclick = () => map.follow(selected);
    return;
  }
  const r = results[selected];
  if (!r?.routes.length) {
    $('recommendations').innerHTML =
      `<p class="empty">${tr('Немає відповідного ланцюга з двох або трьох замовлень. Окреме замовлення можна призначити з біржі.', 'No feasible two- or three-order chain. Assign a single job from the exchange.')}</p>`;
    return;
  }
  $('recommendations').innerHTML = r.routes
    .slice(0, 3)
    .map(
      (x, i) =>
        `<article class="route-card ${routeIndex === i ? 'selected' : ''}"><div class="between"><button class="text-btn" data-route="${i}">${tr('Маршрут', 'Route')} ${i + 1}</button><strong>${money(x.profit)}</strong></div><h4>${esc(titleRoute(x))}</h4><div class="route-kpis"><span>${fmt(x.km, 1)} ${tr('км', 'km')}</span><span>${duration(x.hours)}</span><span>${fmt(x.useful_pct, 1)}%</span></div>${routeIndex === i ? `<div class="actions"><button class="btn primary sm" data-start="${i}">${tr('Відправити', 'Dispatch')}</button><button class="text-btn" data-details="${i}">${tr('Витрати', 'Cost breakdown')}</button></div>` : ''}</article>`,
    )
    .join('');
  $('recommendations')
    .querySelectorAll('[data-route]')
    .forEach(
      (b) =>
        (b.onclick = () => {
          routeIndex = +b.dataset.route;
          renderDispatch();
          metrics();
          drawMap(true);
        }),
    );
  $('recommendations')
    .querySelectorAll('[data-start]')
    .forEach((b) => (b.onclick = () => start(r.routes[+b.dataset.start].orders, b)));
  $('recommendations')
    .querySelectorAll('[data-details]')
    .forEach((b) => (b.onclick = () => routeDialog(r.routes[+b.dataset.details], r)));
}
function start(ids, b) {
  return runAction(b, async () => {
    await api('/api/trips', { vehicle_id: selected, order_ids: ids, scenario });
    notify(tr('Рейс розпочато.', 'Trip started.'));
    await refresh();
  });
}
function compatible(o, v = trip()?.vehicle || vehicle()) {
  if (
    !v.driver ||
    (o.lift_load_kg || 0) > (v.tail_lift_kg || 0) ||
    (o.needs_pallet_jack && !v.pallet_jack)
  )
    return false;
  if (o.offered_vehicle && o.offered_vehicle !== v.id) return false;
  if (o.kind === 'service') return v.skills?.includes(o.skill);
  if (o.kind === 'passenger') return v.goods.includes('passengers') && v.seats >= o.passengers;
  const minimum =
    v.min_cargo_fill ?? vehicles.find((entry) => entry.id === v.id)?.min_cargo_fill ?? 0;
  return (
    v.goods.includes(o.goods || 'general') &&
    v.kg >= o.kg &&
    v.m3 >= o.m3 &&
    Math.max(o.kg / v.kg, o.m3 / v.m3) >= minimum
  );
}
function assignBooking(order) {
  const active = new Map(state.trips.map((t) => [t.vehicle_id, t]));
  const choices = vehicles
    .filter((v) => compatible(order, active.get(v.id)?.vehicle || v))
    .sort((a, b) => Number(active.has(a.id)) - Number(active.has(b.id)));
  const d = dialog(
    tr('Призначити авто', 'Assign vehicle') + ' · ' + order.id,
    `<p>${esc(city(order.a))} → ${esc(city(order.b))} · ${orderType(order)} · ${load(order)}</p>
    <form class="flow"><label class="field">${tr('Сумісні автомобілі', 'Compatible vehicles')}
    <select name="vehicle">${choices
      .map((v) =>
        option(
          v.id,
          vehicleName(v) +
            ' · ' +
            (ctx.drivers[v.driver]?.[lang] || v.driver) +
            ' · ' +
            (active.has(v.id) ? tr('У рейсі', 'On trip') : tr('Вільне авто', 'Idle')),
        ),
      )
      .join('')}</select></label>
    <button class="btn primary" ${choices.length ? '' : 'disabled'}>${tr('Підтвердити призначення', 'Confirm assignment')}</button>
    <p class="form-error" role="alert"></p></form>`,
  );
  const form = d.querySelector('form');
  if (!choices.length)
    form.querySelector('.form-error').textContent = tr(
      'Потрібне інше оснащення або місткість.',
      'A different vehicle or equipment is required.',
    );
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const vid = form.elements.vehicle.value,
        t = active.get(vid);
      if (t) await api(`/api/trips/${t.id}/orders`, { order_id: order.id });
      else await api('/api/trips', { vehicle_id: vid, order_ids: [order.id], scenario });
      d.close();
      notify(tr('Замовлення призначено.', 'Booking assigned.'));
    } catch (error) {
      form.querySelector('.form-error').textContent = error.message;
    } finally {
      button.disabled = false;
      await refresh().catch((err) => notify(err.message, true));
    }
  };
}
function renderOrders() {
  const query = $('order-search').value.trim().toLocaleLowerCase(),
    src = $('source-filter').value,
    status = $('order-status').value,
    region = $('order-region').value;
  const rows = state.orders.filter(
    (o) =>
      (region === 'all' ||
        (region === 'longhaul'
          ? o.market === 'longhaul'
          : region === 'ukraine'
            ? domestic(o)
            : atlas.places[o.a].country !== atlas.places[o.b].country)) &&
      (src === 'all' || src === o.source) &&
      (status === 'all' || status === o.status) &&
      `${o.id} ${city(o.a)} ${city(o.b)} ${o.a} ${o.b}`.toLocaleLowerCase().includes(query),
  );
  const activeSubmission = (o) => o.status !== 'completed' && Boolean(orderOrigin(o));
  rows.sort((a, b) => Number(activeSubmission(b)) - Number(activeSubmission(a)));
  $('order-rows').innerHTML =
    rows
      .slice(0, take)
      .map((o) => {
        const origin = orderOrigin(o);
        const source =
          origin === 'client' && o.source === 'client' ? '' : sources[o.source] || esc(o.source);
        const detail = [source, esc(o.offered_vehicle)].filter(Boolean).join(' · ');
        return `<tr${origin ? ` data-origin="${origin}"` : ''}>
          <td><div class="order-ref"><strong>${esc(o.id)}</strong>${orderOriginBadge(origin)}</div>${detail ? `<small>${detail}</small>` : ''}</td>
          <td>${esc(city(o.a))} → ${esc(city(o.b))}<small>${o.loaded_km ? fmt(o.loaded_km, 1) + ' ' + tr('км із вантажем', 'loaded km') + ' · ' : ''}${tr('Доставити до', 'Due by')} ${duration(o.due)}</small></td>
          <td>${orderType(o)}<small>${load(o)}</small></td>
          <td>${money(o.revenue)}<small>${fmt(o.amount, 2)} ${esc(o.currency)}</small></td>
          <td><span class="status ${o.status}">${statuses[o.status]}</span></td>
          <td>${o.status === 'available' && o.source === 'client' ? `<button class="btn light sm" data-booking-assign="${esc(o.id)}">${tr('Призначити авто', 'Assign vehicle')}</button>` : o.status === 'available' ? `<button class="icon-btn" data-assign="${esc(o.id)}" ${compatible(o) ? '' : 'disabled title="' + tr('Потрібні інше авто, оснащення або місткість', 'Requires a different vehicle, fitting or capacity') + '"'} aria-label="${tr('Призначити', 'Assign')} ${esc(o.id)}">${icon(trip() ? 'plus' : 'arrow', 14)}</button>` : ''}</td></tr>`;
      })
      .join('') ||
    `<tr><td colspan="6" class="empty">${tr('За цими фільтрами замовлень немає.', 'No matching orders.')}</td></tr>`;
  $('order-rows')
    .querySelectorAll('[data-booking-assign]')
    .forEach((b) => {
      b.onclick = () => assignBooking(rows.find((o) => o.id === b.dataset.bookingAssign));
    });
  $('order-rows')
    .querySelectorAll('[data-assign]')
    .forEach(
      (b) =>
        (b.onclick = () => {
          const t = trip();
          if (!t) return start([b.dataset.assign], b);
          return runAction(b, async () => {
            await api(`/api/trips/${t.id}/orders`, { order_id: b.dataset.assign });
            await refresh();
            notify(tr('Замовлення додано до рейсу.', 'Order added to trip.'));
          });
        }),
    );
  $('order-count').textContent = `${Math.min(take, rows.length)} / ${rows.length}`;
  $('more-orders').hidden = take >= rows.length;
}
function renderSources() {
  const st = state.settings;
  $('sources').innerHTML = st.sources
    .map(
      (s) =>
        `<label class="list-row"><span>${sources[s.id] || esc(s.name)}</span><input type="checkbox" data-source="${s.id}" ${s.enabled ? 'checked' : ''} aria-label="${esc(sources[s.id])}"></label>`,
    )
    .join('');
  $('sources')
    .querySelectorAll('input')
    .forEach(
      (b) =>
        (b.onchange = () =>
          runAction(b, async () => {
            await api('/api/settings', { sources: { [b.dataset.source]: b.checked } });
            await refresh();
          })),
    );
  $('feed').checked = st.feed;
  $('agents-toggle').checked = st.agents;
}
function renderPayments() {
  $('payments').innerHTML =
    state.ledger.payments
      .slice(0, 5)
      .map(
        (p) =>
          `<li><span><b>${esc(p.order_id)}</b><br><small>${esc(ctx.drivers[p.driver_id]?.[lang] || p.vehicle_id)} · ${esc(p.vehicle_id)} · ${clockTime(p.paid_at)}</small></span><strong class="positive">+${money(p.amount, 2)}</strong></li>`,
      )
      .join('') ||
    `<li class="sub">${tr('Надходження з’явиться після доставки.', 'The first payment appears after delivery.')}</li>`;
}
function partial() {
  metrics();
  renderFleet();
  renderDispatch();
  renderPayments();
  drawMap();
  $('agents-toggle').checked = state.settings.agents;
  $('feed').checked = state.settings.feed;
  $('batch').textContent = state.settings.feed
    ? tr(
        `Нові замовлення через ${Math.ceil(state.settings.next_batch)} с`,
        `Next batch in ${Math.ceil(state.settings.next_batch)} s`,
      )
    : tr('Потік призупинено', 'Feed paused');
}
async function replan() {
  plansController?.abort();
  plansController = new AbortController();
  const sig = plansController.signal,
    vid = selected;
  $('plan-status').textContent = tr('Розраховуємо…', 'Calculating…');
  try {
    const data = await api(
      '/api/optimize',
      { vehicle_ids: [vid], order_ids: available().map((o) => o.id), scenario },
      sig,
    );
    if (sig.aborted || vid !== selected) return;
    results = data;
    routeIndex = 0;
    renderDispatch();
    metrics();
    drawMap();
    const r = results[selected];
    $('plan-status').textContent =
      `${tr('Допустимих ланцюгів', 'Feasible chains')} · ${fmt(r.feasible)}`;
  } catch (e) {
    if (e.name !== 'AbortError') $('plan-status').textContent = e.message;
  }
}
async function updateNetwork() {
  const ticket = ++netVersion;
  const params = new URLSearchParams({
    vehicle: selected,
    price: scenario.price,
    border_factor: scenario.border_factor,
    toll_factor: scenario.toll_factor,
    traffic: scenario.traffic,
  });
  const n = await api('/api/network?' + params);
  if (ticket !== netVersion) return;
  network = n;
  map.setNetwork(n);
}
function inviteDriver() {
  const d = dialog(
    tr('Запросити водія', 'Invite a driver'),
    `<form id="invite-driver-form" class="flow">
    <label class="field">${tr('Профіль водія', 'Driver profile')}<select name="driver">${Object.entries(
      ctx.drivers,
    )
      .map(([id, n]) => option(id, n[lang], id === vehicle()?.driver))
      .join('')}</select></label>
    <p class="hint">${tr('Передайте одноразовий код обраному водієві. Під час реєстрації він відкриє наявний профіль і призначене авто.', 'Share the one-time code with the selected driver. They can link their existing profile and vehicle when creating their account.')}</p>
    <button class="btn primary" type="submit">${tr('Створити запрошення', 'Create invitation')}</button><p class="form-error" role="alert"></p>
    <label class="field" id="invite-result" hidden>${tr('Код дійсний 24 години', 'Code valid for 24 hours')}<input name="code" readonly autocomplete="off"></label></form>`,
  );
  const form = d.querySelector('form');
  form.elements.driver.onchange = () => {
    $('invite-result').hidden = true;
    form.querySelector('button').disabled = false;
    form.querySelector('.form-error').textContent = '';
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    form.querySelector('button').disabled = true;
    form.elements.driver.disabled = true;
    try {
      const result = await api('/api/fleet/invite', { driver: form.elements.driver.value });
      form.elements.code.value = result.code;
      $('invite-result').hidden = false;
      form.elements.code.select();
    } catch (error) {
      form.querySelector('.form-error').textContent = error.message;
      form.querySelector('button').disabled = false;
    } finally {
      form.elements.driver.disabled = false;
    }
  };
}
function selectVehicle(id, scroll = false) {
  selected = id;
  $('vehicle').value = id;
  routeIndex = 0;
  mapSignature = '';
  renderDispatch();
  renderFleet();
  renderOrders();
  drawMap(true);
  updateNetwork().catch((e) => notify(e.message, true));
  replan();
  if (scroll) $('network').scrollIntoView({ behavior: 'smooth' });
}
async function refresh() {
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  try {
    const d = await api('/api/state');
    state = d;
    ctx.drivers = d.drivers || ctx.drivers;
    if (d.vehicles && d.vehicles.map((v) => v.id).join() !== vehicles.map((v) => v.id).join()) {
      $('vehicle').innerHTML = d.vehicles
        .map((v) => option(v.id, vehicleName(v) + ' · ' + city(v.base), v.id === selected))
        .join('');
    }
    vehicles = d.vehicles || vehicles;
    $('fleet-count').textContent = vehicles.length;
    revision = d.order_revision;
    scenario.traffic = d.settings.traffic;
    renderOrders();
    renderSources();
    partial();
    replan();
  } finally {
    syncing = false;
    if (syncAgain) {
      syncAgain = false;
      await refresh();
    }
  }
}
function connect() {
  let lastTelemetry = Date.now();
  stream = new EventSource(workspacePath('/api/events'));
  stream.onopen = () => {
    $('connected').textContent = tr('З’єднано', 'Connected');
  };
  stream.onerror = () => {
    $('connected').textContent = tr('Відновлюємо зв’язок…', 'Reconnecting…');
  };
  stream.addEventListener('telemetry', (ev) => {
    lastTelemetry = Date.now();
    const d = JSON.parse(ev.data);
    Object.assign(state, { ledger: d.ledger, positions: d.positions, settings: d.settings });
    if (d.order_revision !== revision) {
      refresh().catch((e) => notify(e.message, true));
    } else partial();
  });
  fallbackTimer = setInterval(() => {
    if (Date.now() - lastTelemetry >= 5000) refresh().catch((e) => notify(e.message, true));
  }, 5000);
}
async function init() {
  await boot('operator', [
    ['network', tr('Карта', 'Map')],
    ['fleet', tr('Автопарк', 'Fleet')],
    ['orders', tr('Біржа', 'Exchange')],
  ]);
  const data = await api('/api/bootstrap');
  const showLonghaul = new URLSearchParams(location.search).get('market') === 'ftl';
  if (showLonghaul) selected = 'SEMI';
  state = data;
  vehicles = data.vehicles;
  network = data.network;
  ctx.fx = data.currencies;
  revision = data.order_revision;
  scenario.traffic = data.settings.traffic;
  const metric = (id, label, caption, ico, cls = '') =>
    `<article class="metric ${cls}"><small>${label}${icon(ico, 16)}</small><strong id="${id}">—</strong><em ${id === 'm-revenue' ? 'id="m-paid"' : ''}>${caption}</em></article>`;
  $('app').innerHTML =
    hero(
      'operator',
      tr('Диспетчерська', 'Dispatch dashboard'),
      tr(
        'Керуйте рейсами, завантаженням автопарку та надходженнями за доставку.',
        'Manage fleet assignments, route economics and delivery payments.',
      ),
      `<button class="btn primary" id="hero-add">${icon('plus', 15)} ${tr('Додати замовлення', 'Create an order')}</button> <a class="btn light" href="/presentation/">${tr('Презентація', 'Presentation (UA)')} ↗</a>`,
    ) +
    `<div class="stats">${metric('m-orders', tr('Відкриті замовлення', 'Available orders'), tr('В обраному регіоні', 'In selected region'), 'box')}${metric('m-drivers', tr('Автомобілі у рейсі', 'Vehicles on the road'), tr('Активні / весь автопарк', 'Active / total fleet'), 'truck')}${metric('m-revenue', tr('Отримано за доставки', 'Revenue received'), '', 'wallet', 'green')}${metric('m-profit', tr('Прибуток обраного рейсу', 'Selected trip profit'), tr('Після витрат', 'After costs'), 'chart')}</div><section id="network"><div class="section-head"><div><h2>${tr('Дорожня мережа', 'Road network')}</h2><p class="sub"><span class="dot"></span><span id="connected"></span> · ${tr('Рух і платежі симулюються', 'Simulated movement and payments')}</p></div><div class="seg"><button data-scope="ukraine" class="active">${tr('Україна', 'Ukraine')}</button><button data-scope="europe">${tr('Європа', 'Europe')}</button></div></div><div class="layout"><article class="panel map-panel"><div class="panel-head"><h3>OpenStreetMap</h3><select class="control" id="map-label" aria-label="${tr('Підписи доріг', 'Road labels')}">${[
      ['cost', tr('Вартість дороги', 'Road costs')],
      ['distance', tr('Відстань', 'Distance')],
      ['traffic', tr('Затримки', 'Delays')],
      ['border', tr('Кордон', 'Borders')],
    ]
      .map(([k, l]) => option(k, l))
      .join(
        '',
      )}</select></div><div class="cf-map" id="map"></div><div class="map-foot"><span><i class="legend"></i>${tr('Обраний рейс', 'Selected route')}</span><span><i class="legend empty-road"></i>${tr('Порожній перегін', 'Empty travel')}</span><span><i class="legend traffic"></i>${tr('Модельована затримка', 'Simulated delay')}</span><span>${tr('Натисніть на дорогу для деталізації', 'Select a road for details')}</span></div></article><aside class="panel"><div class="panel-head"><h3>${tr('Планування рейсу', 'Trip planning')}</h3><button class="icon-btn" id="scenario-open" aria-label="${tr('Умови планування', 'Planning settings')}">${icon('settings', 16)}</button></div><div class="padded flow"><label class="field">${tr('Автомобіль', 'Vehicle')}<select id="vehicle">${vehicles.map((v) => option(v.id, `${vehicleName(v)} · ${city(v.base)}`, v.id === selected)).join('')}</select></label><div class="between"><span class="sub" id="vehicle-meta"></span><button class="text-btn" id="equipment">${tr('Оснащення', 'Equipment')}</button></div><div id="recommendations" class="flow"></div><div class="between"><span id="plan-status" class="sub"></span><button class="text-btn" id="recalc">${icon('refresh', 12)} ${tr('Оновити', 'Refresh')}</button></div></div></aside></div></section><section id="fleet"><div class="section-head"><h2>${tr('Автопарк', 'Fleet')} <span class="chip" id="fleet-count">${vehicles.length}</span></h2><div class="actions"><button id="invite-driver" class="btn light sm">${tr('Запросити водія', 'Invite driver')}</button><button id="register-fleet" class="btn light sm">${icon('plus', 14)} ${tr('Реєстрація', 'Registration')}</button><label class="check"><input type="checkbox" id="agents-toggle">${tr('Автодиспетчер', 'Driver agents')}</label></div></div><div id="fleet-cards" class="driver-grid"></div><button class="text-btn" id="more-fleet"></button></section><section id="orders"><div class="section-head"><h2>${tr('Біржа замовлень', 'Order exchange')}</h2><button class="btn primary sm" id="add-order">${icon('plus', 13)} ${tr('Додати', 'Add order')}</button></div><div class="layout"><article class="panel"><div class="filters"><input class="control" type="search" id="order-search" aria-label="${tr('Пошук замовлень', 'Search orders')}" placeholder="${tr('Місто або номер замовлення', 'City or order ID')}"><select class="control" id="source-filter" aria-label="${tr('Джерело', 'Source')}">${option('all', tr('Усі джерела', 'All sources'))}${data.sources.map((s) => option(s.id, sources[s.id])).join('')}</select><select id="order-region" class="control" aria-label="${tr('Напрямок', 'Route region')}">${option('all', tr('Усі напрямки', 'All routes'))}${option('ukraine', tr('По Україні', 'Within Ukraine'))}${option('international', tr('Міжнародні', 'International'))}${option('longhaul', tr('Магістральні · 18–20 т', 'Long-haul · 18–20 t'))}</select><select id="order-status" class="control" aria-label="${tr('Статус', 'Status')}">${option('all', tr('Усі стани', 'All statuses'))}${Object.entries(
      statuses,
    )
      .map(([k, n]) => option(k, n))
      .join(
        '',
      )}</select></div><div class="tablewrap"><table><thead><tr>${[tr('Номер', 'Order'), tr('Маршрут', 'Route'), tr('Вантаж', 'Load'), tr('Дохід', 'Revenue'), tr('Статус', 'Status'), ''].map((t) => `<th>${t}</th>`).join('')}</tr></thead><tbody id="order-rows"></tbody></table></div><div class="panel-head"><span class="sub" id="order-count"></span><button class="text-btn" id="more-orders">${tr('Показати ще', 'Show more')}</button></div></article><aside class="stack"><section class="panel padded"><div class="between"><h3>${tr('Джерела замовлень', 'Order sources')}</h3><label class="check"><input id="feed" type="checkbox">${tr('Потік', 'Live feed')}</label></div><div id="sources"></div><small id="batch" class="sub"></small></section><section class="panel padded"><div class="between"><h3>${tr('Надходження', 'Payments')}</h3><button class="text-btn" id="rates">${tr('Курси НБУ', 'FX rates')}</button></div><ul id="payments" class="rowlist"></ul></section></aside></div></section>`;
  map = new DispatchMap('map', {
    network,
    onRoad: roadDialog,
    onCity: (k) => {
      $('order-search').value = city(k);
      renderOrders();
      $('orders').scrollIntoView();
    },
    onDriver: (id) => selectVehicle(id),
  });
  $('map-label').onchange = (e) => map.setLabel(e.target.value);
  document.querySelectorAll('[data-scope]').forEach(
    (b) =>
      (b.onclick = () => {
        scope = b.dataset.scope;
        document
          .querySelectorAll('[data-scope]')
          .forEach((n) => n.classList.toggle('active', n === b));
        map.setScope(scope);
        renderOrders();
        metrics();
        replan();
      }),
  );
  $('vehicle').onchange = (e) => selectVehicle(e.target.value);
  $('invite-driver').hidden = ctx.presentation;
  $('invite-driver').onclick = inviteDriver;
  $('equipment').onclick = () => fleetConfig(vehicle(), refresh);
  $('scenario-open').onclick = () =>
    scenarioDialog(scenario, async (next) => {
      scenario = next;
      await updateNetwork();
      await refresh();
    });
  $('rates').onclick = () =>
    fxDialog(() => {
      partial();
      renderOrders();
    });
  $('recalc').onclick = replan;
  $('more-fleet').onclick = () => {
    allFleet = !allFleet;
    renderFleet();
  };
  $('register-fleet').onclick = () =>
    registerFleet(async (result) => {
      await refresh();
      if (result.vehicle_id) selectVehicle(result.vehicle_id);
      notify(tr('Реєстрацію збережено.', 'Registration saved.'));
    });
  $('agents-toggle').onchange = (e) =>
    runAction(e.target, async () => {
      await api('/api/settings', { agents: e.target.checked });
      await refresh();
    });
  $('feed').onchange = (e) =>
    runAction(e.target, async () => {
      await api('/api/settings', { feed: e.target.checked });
      await refresh();
    });
  $('hero-add').onclick = $('add-order').onclick = () => newOrder(refresh);
  $('order-search').oninput = renderOrders;
  $('order-status').onchange =
    $('source-filter').onchange =
    $('order-region').onchange =
      () => {
        take = 8;
        renderOrders();
      };
  $('more-orders').onclick = () => {
    take += 12;
    renderOrders();
  };
  document.addEventListener('currencychange', () => {
    partial();
    renderOrders();
    map.drawLabels();
  });
  if (showLonghaul) {
    $('order-region').value = 'longhaul';
    await updateNetwork();
  }
  renderOrders();
  renderSources();
  partial();
  await replan();
  connect();
  $('app').removeAttribute('aria-busy');
  if (showLonghaul && location.hash === '#orders') $('orders').scrollIntoView();
  window.addEventListener('pagehide', () => {
    stream.close();
    clearInterval(fallbackTimer);
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      connect();
      refresh().catch((err) => notify(err.message, true));
    }
  });
}
init().catch(showFatal);
