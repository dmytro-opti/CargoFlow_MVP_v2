import { icon } from './icons.js';
import { RoadMap } from './map.js';

const $ = (id) => document.getElementById(id);
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const number = (value, digits = 0) =>
  new Intl.NumberFormat('en-GB', { maximumFractionDigits: digits }).format(value || 0);
const symbols = { UAH: '₴', EUR: '€', PLN: 'zł ', MDL: 'L ', USD: '$' };
const drivers = {
  VAN: { name: 'Oleksandr K.', initials: 'OK', color: '#eee3d2' },
  TRUCK: { name: 'Andrii M.', initials: 'AM', color: '#dce4da' },
  SEMI: { name: 'Maksym S.', initials: 'MS', color: '#e4dfd4' },
  CAR: { name: 'Iryna V.', initials: 'IV', color: '#e8dcd4' },
};
const costs = {
  fuel: 'Fuel',
  driver: 'Driver & time',
  border_fees: 'Border fees',
  tolls: 'Road tolls',
  wear: 'Vehicle wear',
  handling: 'Order handling',
};
const defaultScenario = {
  price: 1.6,
  return_base: true,
  toll_factor: 1,
  border_factor: 1,
  min_useful: 0,
  require_backhaul: false,
};
let currency = 'UAH';
try {
  const saved = localStorage.getItem('cargoflow-currency');
  if (saved in symbols) currency = saved;
} catch {}
const state = {
  orders: [],
  sources: [],
  vehicles: [],
  trips: [],
  positions: [],
  ledger: { revenue: 0, deliveries: 0, payments: [], by_vehicle: {} },
  settings: { feed: true, agents: false, next_batch: 5 },
  currencies: { rates: { EUR: 1, UAH: 49, PLN: 4.2, MDL: 19, USD: 1.1 } },
  network: null,
  results: {},
  vehicle: 'VAN',
  scope: 'ukraine',
  routeIndex: 0,
  scenario: { ...defaultScenario },
  orderRevision: 0,
  show: 8,
};
let roadMap,
  stream,
  optimizationController,
  optimizationSequence = 0,
  refreshPromise,
  refreshAgain = false;
let paidIds = new Set(),
  initialTelemetry = true,
  intakeSource = 'manual',
  parsedText = '';

export function duration(hours) {
  const minutes = Math.max(0, Math.round(Number(hours) * 60));
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}
function money(eur, compact = false) {
  const value = Number(eur) * state.currencies.rates[currency];
  return (
    symbols[currency] + (compact && value >= 1000 ? number(value / 1000, 1) + 'k' : number(value))
  );
}
function originalMoney(amount, code) {
  return (symbols[code] || code + ' ') + number(amount);
}
function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon);
    el.removeAttribute('data-icon');
  });
}
async function api(url, data, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    ...(data !== undefined ? { method: 'POST', body: JSON.stringify(data) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || `Request failed (${response.status})`);
  return result;
}
function toast(message, error = false) {
  const node = document.createElement('div');
  node.className = 'toast' + (error ? ' error' : '');
  node.textContent = message;
  $('toasts').append(node);
  setTimeout(() => node.remove(), 5500);
  while ($('toasts').children.length > 3) $('toasts').firstElementChild.remove();
}
function domestic(order) {
  return (
    state.network.cities[order.a]?.country === 'UA' &&
    state.network.cities[order.b]?.country === 'UA'
  );
}
function inScope(order) {
  return state.scope === 'europe' || domestic(order);
}
function enabled(order) {
  return state.sources.find((s) => s.id === order.source)?.enabled !== false;
}
function available() {
  return state.orders.filter((o) => o.status === 'available' && inScope(o) && enabled(o));
}
function activeTrip(id = state.vehicle) {
  return state.trips.find((t) => t.vehicle_id === id);
}
function selectedRoute() {
  return activeTrip()?.route || state.results[state.vehicle]?.routes[state.routeIndex] || null;
}
function routeCities(route) {
  const byId = new Map(state.orders.map((o) => [o.id, o]));
  return route.orders.flatMap((id, i) => {
    const o = byId.get(id);
    return o ? (i ? [o.b] : [o.a, o.b]) : [id];
  });
}
function routeLine(route) {
  return routeCities(route)
    .map((city) => `<b>${esc(city)}</b>`)
    .join('<span>→</span>');
}
function selectVehicle(id, scroll = false) {
  state.vehicle = id;
  state.routeIndex = 0;
  $('vehicle').value = id;
  renderRecommendations();
  renderOrders();
  renderFleet();
  updateMap();
  updateNetwork();
  if (scroll)
    document
      .querySelector('.workspace-grid')
      .scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function updateMap() {
  if (!roadMap) return;
  roadMap.setRoute(selectedRoute(), state.vehicle, state.trips);
  roadMap.setPositions(state.positions);
}
function updateMetrics() {
  $('metric-orders').textContent = number(available().length);
  $('nav-count').textContent = number(available().length);
  $('orders-change').textContent =
    `${state.scope === 'ukraine' ? 'Domestic' : 'Domestic & cross-border'} · ${state.sources.filter((s) => s.enabled).length} connected sources`;
  $('metric-drivers').innerHTML = `${state.positions.length} <em>/ 4</em>`;
  $('driver-caption').textContent = state.settings.agents
    ? 'Driver agents are dispatching automatically'
    : 'Ready for the next opportunity';
  $('metric-revenue').textContent = money(state.ledger.revenue);
  $('metric-deliveries').textContent =
    `${state.ledger.deliveries} ${state.ledger.deliveries === 1 ? 'delivery' : 'deliveries'} paid`;
  const routes = [
    ...Object.entries(state.results)
      .filter(([vehicleId]) => !activeTrip(vehicleId))
      .flatMap(([, result]) => result.routes.slice(0, 1)),
    ...state.trips.map((trip) => trip.route),
  ];
  const best = routes.sort((a, b) => b.profit - a.profit)[0];
  $('metric-profit').textContent = best ? money(best.profit) : '—';
  $('profit-caption').textContent = best
    ? `${best.orders.length} orders · ${number(best.km)} km · ${best.useful_pct}% useful`
    : 'No routes meet the current rules';
}
function renderRecommendations() {
  const vehicle = state.vehicles.find((v) => v.id === state.vehicle);
  if (!vehicle) return;
  $('vehicle-meta').textContent =
    `${number(vehicle.kg)} kg capacity · ${vehicle.m3} m³ · Base: ${vehicle.base}`;
  const trip = activeTrip();
  if (trip) {
    const p = state.positions.find((p) => p.id === trip.id);
    const completed = new Set(p?.completed || []);
    $('recommendations').innerHTML =
      `<div class="active-trip-box"><span class="badge">${trip.agent ? 'DRIVER AGENT' : 'ACTIVE TRIP'} · ${esc(trip.vehicle_id)}</span><h4>${p ? esc(p.phase) : 'Ready to depart'} ${icon('arrow', 14)} ${esc(p?.next_city || vehicle.base)}</h4><div class="progress-track"><i style="width:${p?.progress || 0}%"></i></div><p>${p ? duration(p.remaining) : duration(trip.route.hours)} remaining · ${completed.size}/${trip.orders.length} delivered</p>${trip.orders.map((o) => `<div class="trip-order-item"><b>${completed.has(o.id) ? '✓ ' : ''}${esc(o.id)}</b><span>${esc(o.a)} → ${esc(o.b)}</span></div>`).join('')}<p>Add compatible orders from the exchange while the trip is underway.</p><button class="text-button" id="active-route-details">View route economics ${icon('arrow', 13)}</button></div>`;
    $('active-route-details').onclick = () => openRoute(trip.route);
    return;
  }
  const result = state.results[state.vehicle];
  if (!result?.routes.length) {
    $('recommendations').innerHTML =
      `<div class="empty-state">${icon('route', 28)}No matching route yet.<br><br>Try Europe, relax your planning rules, or add orders for this vehicle.</div>`;
    return;
  }
  if (state.routeIndex >= result.routes.length) state.routeIndex = 0;
  $('recommendations').innerHTML = result.routes
    .slice(0, 3)
    .map(
      (route, i) =>
        `<article class="route-card ${i === state.routeIndex ? 'selected' : ''}" data-route="${i}" tabindex="0" role="button" aria-label="Select route ${i + 1}, profit ${esc(money(route.profit))}"><div class="route-card-top"><span class="badge">${i === 0 ? 'BEST OPPORTUNITY' : 'ALTERNATIVE ' + i}</span><strong class="route-profit">${money(route.profit)}</strong></div><div class="route-city-line">${routeLine(route)}</div><div class="route-mini-meta"><span>${icon('route', 12)} ${number(route.km)} km</span><span>${icon('clock', 12)} ${duration(route.hours)}</span><span>${route.useful_pct}% useful</span></div>${i === state.routeIndex ? `<div class="route-card-actions"><button class="text-button" data-details="${i}">Cost breakdown ${icon('diagonal', 12)}</button><button class="button primary" data-start="${i}">Start trip ${icon('arrow', 12)}</button></div>` : ''}</article>`,
    )
    .join('');
  $('recommendations')
    .querySelectorAll('[data-route]')
    .forEach((el) => {
      const action = () => {
        state.routeIndex = Number(el.dataset.route);
        renderRecommendations();
        updateMap();
      };
      el.onclick = (e) => {
        if (!e.target.closest('button')) action();
      };
      el.onkeydown = (e) => {
        if (e.target === el && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          action();
        }
      };
    });
  $('recommendations')
    .querySelectorAll('[data-start]')
    .forEach((el) => (el.onclick = () => startTrip(result.routes[+el.dataset.start].orders, el)));
  $('recommendations')
    .querySelectorAll('[data-details]')
    .forEach((el) => (el.onclick = () => openRoute(result.routes[+el.dataset.details])));
}
async function recalculate() {
  optimizationController?.abort();
  optimizationController = new AbortController();
  const ticket = ++optimizationSequence;
  $('optimization-status').innerHTML = `${icon('refresh', 11)} Finding better routes…`;
  try {
    const result = await api(
      '/api/optimize',
      { order_ids: available().map((o) => o.id), scenario: state.scenario },
      { signal: optimizationController.signal },
    );
    if (ticket !== optimizationSequence) return;
    state.results = result;
    state.routeIndex = 0;
    renderRecommendations();
    updateMap();
    updateMetrics();
    const item = result[state.vehicle];
    $('optimization-status').innerHTML =
      `<i class="live-dot"></i> ${item?.feasible || 0} routes · ${item?.search === 'exhaustive' ? 'full search' : 'bounded search'}`;
  } catch (error) {
    if (error.name !== 'AbortError') {
      toast(error.message, true);
      $('optimization-status').textContent = 'Planning failed · try recalculating';
    }
  }
}
async function refreshState(replan = true) {
  if (refreshPromise) {
    refreshAgain = true;
    return refreshPromise;
  }
  refreshPromise = (async () => {
    const data = await api('/api/state');
    Object.assign(state, {
      orders: data.orders,
      sources: data.sources,
      trips: data.trips,
      positions: data.positions,
      ledger: data.ledger,
      settings: data.settings,
      orderRevision: data.order_revision,
    });
    renderOrders();
    renderSources();
    renderFleet();
    renderPayments();
    renderSettings();
    updateMetrics();
    updateMap();
    if (replan) recalculate();
    else renderRecommendations();
  })();
  try {
    await refreshPromise;
  } catch (error) {
    toast(error.message, true);
  } finally {
    refreshPromise = null;
    if (refreshAgain) {
      refreshAgain = false;
      refreshState(replan);
    }
  }
}
async function startTrip(ids, button) {
  if (button) button.disabled = true;
  try {
    const trip = await api('/api/trips', {
      vehicle_id: state.vehicle,
      order_ids: ids,
      scenario: state.scenario,
    });
    toast(`${drivers[state.vehicle].name} accepted ${trip.orders.length} orders. Trip started.`);
    await refreshState();
  } catch (error) {
    toast(error.message, true);
    await refreshState();
  } finally {
    if (button) button.disabled = false;
  }
}
function renderFleet() {
  $('fleet-cards').innerHTML = state.vehicles
    .map((vehicle) => {
      const driver = drivers[vehicle.id],
        p = state.positions.find((p) => p.vehicle_id === vehicle.id),
        ledger = state.ledger.by_vehicle[vehicle.id];
      return `<article class="driver-card ${p ? 'active' : ''} ${state.vehicle === vehicle.id ? 'selected' : ''}" data-driver="${vehicle.id}" role="button" tabindex="0" aria-label="Select ${esc(driver.name)} driving ${esc(vehicle.name)}"><div class="driver-top"><span class="driver-avatar" style="background:${driver.color}">${driver.initials}</span><div><h4>${driver.name}</h4><small>${esc(vehicle.name)} · ${vehicle.id}</small></div><span class="badge">${p ? 'ON TRIP' : 'AVAILABLE'}</span></div><div class="driver-route"><span>${p ? esc(p.phase) : 'At base · ' + esc(vehicle.base)}</span>${icon(p ? 'arrow' : 'pin', 13)}</div><div class="progress-track"><i style="width:${p ? p.progress : 0}%"></i></div><div class="driver-next"><span>${p ? 'Next: ' + esc(p.next_city) : number(vehicle.kg) + ' kg · ' + vehicle.m3 + ' m³'}</span><span>${p ? Math.round(p.progress) + '%' : ''}</span></div><div class="driver-footer"><span>${p ? duration(p.remaining) + ' left' : esc(vehicle.plate)}</span><b>${money(ledger?.revenue || 0)} received</b></div></article>`;
    })
    .join('');
  $('fleet-cards')
    .querySelectorAll('[data-driver]')
    .forEach((el) => {
      el.onclick = () => selectVehicle(el.dataset.driver, true);
      el.onkeydown = (e) => {
        if (e.key === 'Enter') selectVehicle(el.dataset.driver, true);
      };
    });
}
function renderOrders() {
  const query = $('order-search').value.toLowerCase(),
    source = $('source-filter').value,
    status = $('order-status').value;
  const rows = state.orders.filter(
    (o) =>
      inScope(o) &&
      (!query || `${o.id} ${o.a} ${o.b}`.toLowerCase().includes(query)) &&
      (source === 'all' || o.source === source) &&
      (status === 'all' || o.status === status),
  );
  const sources = new Map(state.sources.map((s) => [s.id, s]));
  $('order-rows').innerHTML =
    rows
      .slice(0, state.show)
      .map((o) => {
        const source = sources.get(o.source);
        const assigning = Boolean(activeTrip());
        return `<tr><td><span class="order-id">${esc(o.id)}</span><span class="source-subtitle"><i class="${source?.color || ''}"></i>${esc(source?.name || o.source)}</span></td><td><div class="order-route">${esc(o.a)} ${icon('arrow', 12)} ${esc(o.b)}</div><div class="order-time">Pickup within ${duration(o.late)} · due ${duration(o.due)}</div></td><td><span class="cargo-meta">${o.kind === 'service' ? 'Electrician · ' + duration(o.service_hours) : number(o.kg) + ' kg · ' + number(o.m3, 1) + ' m³'}</span></td><td><strong class="order-price">${money(o.revenue)}</strong><small class="original-price">${o.currency !== currency ? originalMoney(o.amount, o.currency) : 'Order revenue'}</small></td><td><span class="status-tag ${esc(o.status)}">${{ available: 'Available', reserved: 'In transit', completed: 'Paid' }[o.status] || esc(o.status)}</span></td><td>${o.status === 'available' ? `<button class="order-action" data-assign="${esc(o.id)}" aria-label="${assigning ? 'Add' : 'Assign'} ${esc(o.id)} ${assigning ? 'to active trip' : 'to ' + state.vehicle}" title="${assigning ? 'Add to active trip' : 'Assign to ' + state.vehicle}">${icon(assigning ? 'plus' : 'arrow', 12)}</button>` : icon(o.status === 'completed' ? 'check' : 'truck', 13)}</td></tr>`;
      })
      .join('') ||
    '<tr><td colspan="6"><div class="empty-state">No orders match your filters.</div></td></tr>';
  $('order-count').textContent =
    `Showing ${Math.min(rows.length, state.show)} of ${rows.length} ${state.scope === 'ukraine' ? 'domestic ' : ''}orders`;
  $('load-more').hidden = rows.length <= state.show;
  $('order-rows')
    .querySelectorAll('[data-assign]')
    .forEach(
      (el) =>
        (el.onclick = async () => {
          const trip = activeTrip();
          if (trip) {
            el.disabled = true;
            try {
              await api(`/api/trips/${trip.id}/orders`, { order_id: el.dataset.assign });
              toast(
                'Order accepted. Planned deliveries stay in place; the final return is updated.',
              );
              await refreshState();
            } catch (error) {
              toast(error.message, true);
            } finally {
              el.disabled = false;
            }
          } else await startTrip([el.dataset.assign], el);
        }),
    );
}
function renderSources() {
  $('source-list').innerHTML = state.sources
    .map(
      (s) =>
        `<div class="source-row"><span class="source-icon ${s.color}">${s.short}</span><div class="source-text"><strong>${esc(s.name)}</strong><small>${esc(s.description)}</small></div><span class="source-count">${state.orders.filter((o) => o.source === s.id && o.status === 'available' && inScope(o)).length}</span><button class="switch" role="switch" aria-checked="${s.enabled}" data-source="${s.id}" aria-label="${s.enabled ? 'Disable' : 'Enable'} ${esc(s.name)}"><i></i></button></div>`,
    )
    .join('');
  $('source-list')
    .querySelectorAll('[data-source]')
    .forEach(
      (el) =>
        (el.onclick = async () => {
          el.disabled = true;
          try {
            await api('/api/settings', {
              sources: { [el.dataset.source]: el.getAttribute('aria-checked') !== 'true' },
            });
            await refreshState();
          } catch (error) {
            toast(error.message, true);
          }
        }),
    );
  const selected = $('source-filter').value;
  $('source-filter').innerHTML =
    '<option value="all">All sources</option>' +
    state.sources.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  $('source-filter').value = selected || 'all';
}
function renderPayments() {
  const payments = state.ledger.payments;
  if (!payments.length) {
    $('payment-list').innerHTML =
      `<div class="empty-payments">${icon('wallet', 25)}<p>A delivery becomes a payment.</p><small>Start a trip or enable driver agents to see your revenue grow here.</small></div>`;
    return;
  }
  $('payment-list').innerHTML = payments
    .slice(0, 5)
    .map(
      (p) =>
        `<div class="payment-row"><span class="payment-icon">${icon('check', 12)}</span><div class="payment-text"><strong>${esc(p.order_id)} · ${esc(p.vehicle_id)}</strong><small>Demo payment settled · ${new Date(p.paid_at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv' })}</small></div><span class="payment-amount">+${money(p.amount)}</span></div>`,
    )
    .join('');
}
function renderSettings() {
  $('agents-toggle').setAttribute('aria-checked', String(state.settings.agents));
  $('feed-toggle').innerHTML = icon(state.settings.feed ? 'pause' : 'play', 16);
  $('feed-toggle').setAttribute(
    'aria-label',
    `${state.settings.feed ? 'Pause' : 'Resume'} live order feed`,
  );
  $('feed-status').innerHTML = state.settings.feed
    ? `<i class="live-dot"></i> Next batch in <b id="countdown">${Math.ceil(state.settings.next_batch)}</b>s`
    : '<i class="live-dot offline"></i> Order feed paused';
}
function showRoad(edge, routeEdge) {
  const detail = $('road-detail'),
    selected = routeEdge;
  detail.hidden = false;
  detail.innerHTML = `<div class="road-heading"><h4>${esc(edge.a)} → ${esc(edge.b)}</h4><button class="text-button" id="road-close" aria-label="Close road details">${icon('close', 13)}</button></div><span class="badge">${number(edge.km)} KM · ${duration(edge.km / 65)} DRIVING</span><dl><dt>Fuel · empty vehicle</dt><dd>${money(edge.fuel)}</dd><dt>Vehicle wear</dt><dd>${money(edge.wear)}</dd><dt>Driver & border time</dt><dd>${money(edge.driver)}</dd><dt>Road tolls</dt><dd>${money(edge.toll)}</dd><dt>Border fees</dt><dd>${money(edge.fee)}</dd><dt>Border delay</dt><dd>${duration(edge.border_hours)}</dd></dl><div class="road-total"><span>${selected ? 'Assigned segment' : 'Estimated road cost'}</span><b>${money(selected?.cost ?? edge.cost)}</b></div><small>${selected ? 'Assigned cost includes this load and simulated rest. Breakdown above is the empty-vehicle estimate.' : 'Estimate for the selected vehicle. Loaded travel and mandatory rest can increase the actual cost.'}</small>`;
  $('road-close').onclick = () => (detail.hidden = true);
}
function openRoute(route) {
  const result = state.results[state.vehicle];
  $('route-details').innerHTML =
    `<div class="route-city-line">${routeLine(route)}</div><div class="route-summary"><div><small>NET PROFIT</small><strong>${money(route.profit)}</strong></div><div><small>TOTAL DISTANCE</small><strong>${number(route.km)} km</strong></div><div><small>TRIP DURATION</small><strong>${duration(route.hours)}</strong></div></div><p class="hint">Revenue ${money(route.revenue)} · ${route.useful_pct}% useful travel · ${number(route.empty_km)} km empty · Rest ${duration(route.rest_hours)} · Border ${duration(route.border_hours)}</p><h4>Where the costs go</h4>${Object.entries(
      route.costs,
    )
      .map(
        ([key, value]) =>
          `<div class="cost-row"><span>${costs[key]}</span><div class="cost-bar"><i style="width:${(value / Math.max(...Object.values(route.costs), 1)) * 100}%"></i></div><span>${money(value)}</span></div>`,
      )
      .join('')}<h4>Compare your possibilities</h4><div class="strategy-grid">${[
      [result?.baseline, 'One order & return'],
      [result?.best2, 'Best two-order chain'],
      [result?.best3, 'Best three-order chain'],
    ]
      .map(
        ([r, label]) =>
          `<div>${label}<b>${r ? money(r.profit) : 'No feasible route'}</b>${r ? number(r.km) + ' km · ' + duration(r.hours) : 'Try different planning rules'}</div>`,
      )
      .join(
        '',
      )}</div><h4>Trip timeline · elapsed time</h4><div class="timeline">${route.events.map((e) => `<div class="timeline-row">${icon(e.km ? 'route' : e.type === 'delivered' ? 'check' : 'clock', 12)}<div>${e.km ? `${esc(e.from)} → ${esc(e.to)} · ${e.type === 'empty' ? 'empty' : e.type === 'service' ? 'service' : 'cargo'} · ${e.km} km` : e.type === 'delivered' ? 'Delivered ' + esc(e.id) : esc(e.type === 'sleep' ? 'Daily rest' : e.type === 'break' ? 'Driving break' : e.type === 'wait' ? 'Waiting for pickup' : e.type)}</div><span>${duration(e.end)}</span></div>`).join('')}</div><p class="hint">Routes are independent recommendations for each vehicle. Dispatch reserves jobs to prevent duplicate assignments. Larger order pools use bounded search; the highest score is not a guarantee of a global optimum.</p>`;
  $('route-dialog').showModal();
}
async function updateNetwork() {
  try {
    const params = new URLSearchParams({
      vehicle: state.vehicle,
      price: state.scenario.price,
      toll_factor: state.scenario.toll_factor,
      border_factor: state.scenario.border_factor,
    });
    const network = await api('/api/network?' + params);
    state.network = network;
    roadMap.setNetwork(network);
  } catch (error) {
    toast(error.message, true);
  }
}
function setScope(scope) {
  state.scope = scope;
  state.routeIndex = 0;
  state.show = 8;
  $('road-detail').hidden = true;
  document
    .querySelectorAll('[data-scope]')
    .forEach((el) => el.classList.toggle('active', el.dataset.scope === scope));
  $('map-title').textContent =
    scope === 'ukraine' ? 'Ukraine road network' : 'Ukraine ↔ Europe network';
  $('map-cities').textContent =
    Object.values(state.network.cities).filter((c) => scope === 'europe' || c.country === 'UA')
      .length + ' hubs';
  roadMap.setScope(scope);
  renderOrders();
  renderSources();
  updateMetrics();
  recalculate();
}
function setCurrency(value) {
  currency = value;
  $('currency').value = value;
  try {
    localStorage.setItem('cargoflow-currency', value);
  } catch {}
  roadMap?.setMoney(money);
  updateMetrics();
  renderRecommendations();
  renderOrders();
  renderFleet();
  renderPayments();
  if ($('rates-dialog').open) renderRates();
}
function openOrder(mode = 'text') {
  const form = $('order-form');
  form.reset();
  for (const name of ['kg', 'm3']) form.elements[name].disabled = false;
  form.elements.service_hours.disabled = true;
  $('service-duration').hidden = true;
  form.elements.id.value = 'ORD-' + crypto.randomUUID().slice(0, 8).toUpperCase();
  form.elements.currency.value = currency;
  form.elements.a.value = 'Kyiv';
  form.elements.b.value = 'Lviv';
  intakeSource = 'manual';
  parsedText = '';
  $('parse-notice').hidden = true;
  $('order-error').textContent = '';
  $('intake-text').value = '';
  setIntake(mode);
  $('order-dialog').showModal();
}
function setIntake(mode) {
  document
    .querySelectorAll('[data-intake]')
    .forEach((el) => el.classList.toggle('active', el.dataset.intake === mode));
  $('text-intake').hidden = mode !== 'text';
  $('order-form').hidden = mode !== 'form';
}
function renderRates() {
  const fx = state.currencies;
  $('rate-details').innerHTML =
    Object.entries(fx.rates)
      .map(
        ([code, rate]) =>
          `<div class="rate-row"><span>${esc(fx.names[code])} <small class="muted">${code}</small></span><b>€1 = ${symbols[code]}${number(rate, 4)}</b></div>`,
      )
      .join('') +
    `<p class="rate-summary"><a href="${esc(fx.url)}" target="_blank" rel="noopener">${esc(fx.source)}</a> · effective ${esc(fx.date)}<br>${fx.live ? 'Retrieved from the provider.' : 'Saved reference snapshot. Refresh to check the latest published rates.'}<br>${esc(fx.note)}<br>Existing orders and settled payments retain their EUR value; a rate refresh updates new intake and display conversions.</p>`;
}
function connectStream() {
  stream = new EventSource('/api/events');
  stream.onopen = () => {
    $('connection').innerHTML = '<i class="live-dot"></i> System live';
    $('global-error').hidden = true;
  };
  stream.onerror = () => {
    $('connection').innerHTML = '<i class="live-dot offline"></i> Reconnecting';
  };
  stream.addEventListener('telemetry', (event) => {
    try {
      const data = JSON.parse(event.data);
      Object.assign(state, {
        positions: data.positions,
        ledger: data.ledger,
        settings: data.settings,
      });
      renderFleet();
      renderPayments();
      renderSettings();
      updateMetrics();
      roadMap?.setPositions(state.positions);
      if (activeTrip()) renderRecommendations();
      for (const payment of data.ledger.payments) {
        if (!initialTelemetry && !paidIds.has(payment.order_id))
          toast(
            `Delivery ${payment.order_id} complete. ${money(payment.amount)} demo payment received.`,
          );
        paidIds.add(payment.order_id);
      }
      initialTelemetry = false;
      if (data.order_revision !== state.orderRevision) refreshState();
    } catch (error) {
      console.error('Telemetry update failed', error);
    }
  });
}
function bindEvents() {
  $('currency').onchange = (e) => setCurrency(e.target.value);
  $('vehicle').onchange = (e) => selectVehicle(e.target.value);
  document
    .querySelectorAll('[data-scope]')
    .forEach((el) => (el.onclick = () => setScope(el.dataset.scope)));
  document.querySelectorAll('[data-label]').forEach(
    (el) =>
      (el.onclick = () => {
        document
          .querySelectorAll('[data-label]')
          .forEach((b) => b.classList.toggle('active', b === el));
        roadMap.setLabel(el.dataset.label);
      }),
  );
  $('recalculate').onclick = () => {
    updateNetwork();
    recalculate();
  };
  $('add-order').onclick = () => openOrder();
  $('hero-add').onclick = () => openOrder();
  document
    .querySelectorAll('[data-close]')
    .forEach((el) => (el.onclick = () => el.closest('dialog').close()));
  document.querySelectorAll('dialog').forEach((dialog) =>
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        )
          dialog.close();
      }
    }),
  );
  document
    .querySelectorAll('[data-intake]')
    .forEach((el) => (el.onclick = () => setIntake(el.dataset.intake)));
  $('intake-example').onclick = () => {
    $('intake-text').value =
      'Київ → Львів, 800 кг, 8 м³, 42000 грн. Забрати за 6 год, доставити за 24 год.';
  };
  $('parse-order').onclick = async () => {
    const button = $('parse-order');
    button.disabled = true;
    $('order-error').textContent = '';
    try {
      const text = $('intake-text').value,
        result = await api('/api/parse', { text });
      const form = $('order-form');
      for (const [key, value] of Object.entries(result.order))
        if (form.elements[key]) form.elements[key].value = value ?? '';
      intakeSource = 'text';
      parsedText = text;
      setIntake('form');
      updateServiceFields();
      const messages = [...result.warnings];
      if (result.missing.length)
        messages.unshift('Please complete: ' + result.missing.join(', ') + '.');
      else
        messages.unshift('Order extracted. Check the details below, then add it to the exchange.');
      $('parse-notice').textContent = messages.join(' ');
      $('parse-notice').hidden = false;
    } catch (error) {
      $('order-error').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  const updateServiceFields = () => {
    const form = $('order-form'),
      service = form.elements.kind.value === 'service';
    $('service-duration').hidden = !service;
    form.elements.service_hours.disabled = !service;
    for (const name of ['kg', 'm3']) {
      form.elements[name].disabled = service;
      if (service) form.elements[name].value = 0;
    }
  };
  $('order-form').elements.kind.onchange = updateServiceFields;
  $('order-form').onsubmit = async (e) => {
    e.preventDefault();
    const form = e.currentTarget,
      button = form.querySelector('[type=submit]');
    button.disabled = true;
    $('order-error').textContent = '';
    const order = Object.fromEntries(new FormData(form));
    for (const name of ['kg', 'm3', 'amount', 'early', 'late', 'due', 'service_hours'])
      order[name] = Number(order[name] || 0);
    if (order.kind === 'service') Object.assign(order, { kg: 0, m3: 0, skill: 'electric' });
    else Object.assign(order, { service_hours: 0, skill: null });
    try {
      await api('/api/orders', { order, source: intakeSource, text: parsedText });
      $('order-dialog').close();
      toast(`Order ${order.id} added. Routes are being recalculated.`);
      await refreshState();
    } catch (error) {
      $('order-error').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  $('scenario-open').onclick = () => {
    const form = $('scenario-form');
    for (const [key, value] of Object.entries(state.scenario))
      if (form.elements[key]) {
        if (typeof value === 'boolean') form.elements[key].checked = value;
        else
          form.elements[key].value =
            key === 'price' ? Number((value * state.currencies.rates[currency]).toFixed(3)) : value;
      }
    $('fuel-label').textContent = `Fuel price, ${symbols[currency].trim()} / litre`;
    $('scenario-dialog').showModal();
  };
  $('scenario-form').onsubmit = (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    state.scenario = {
      price: Number(form.elements.price.value) / state.currencies.rates[currency],
      toll_factor: Number(form.elements.toll_factor.value),
      border_factor: Number(form.elements.border_factor.value),
      min_useful: Number(form.elements.min_useful.value),
      return_base: form.elements.return_base.checked,
      require_backhaul: form.elements.require_backhaul.checked,
    };
    $('scenario-dialog').close();
    updateNetwork();
    recalculate();
    toast('Planning rules updated.');
  };
  $('agents-toggle').onclick = async () => {
    const enabled = !state.settings.agents;
    $('agents-toggle').disabled = true;
    try {
      await api('/api/settings', { agents: enabled });
      toast(
        enabled
          ? 'Driver agents enabled. Available domestic orders will be claimed automatically.'
          : 'Driver agents paused. Current trips will finish.',
      );
      await refreshState();
    } catch (error) {
      toast(error.message, true);
    } finally {
      $('agents-toggle').disabled = false;
    }
  };
  $('feed-toggle').onclick = async () => {
    try {
      await api('/api/settings', { feed: !state.settings.feed });
      await refreshState(false);
    } catch (error) {
      toast(error.message, true);
    }
  };
  for (const id of ['order-search', 'source-filter', 'order-status'])
    $(id).addEventListener(id === 'order-search' ? 'input' : 'change', () => {
      state.show = 8;
      renderOrders();
    });
  $('load-more').onclick = () => {
    state.show += 16;
    renderOrders();
  };
  $('rates-open').onclick = () => {
    renderRates();
    $('rates-dialog').showModal();
  };
  $('refresh-rates').onclick = async () => {
    const button = $('refresh-rates');
    button.disabled = true;
    try {
      const result = await api('/api/currencies/refresh', {});
      state.currencies = result;
      renderRates();
      setCurrency(currency);
      toast(result.warning || 'Reference rates updated.', Boolean(result.warning));
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
    }
  };
  document.querySelectorAll('.nav-link').forEach(
    (el) =>
      (el.onclick = () => {
        document
          .querySelectorAll('.nav-link')
          .forEach((a) => a.classList.toggle('active', a === el));
      }),
  );
  window.addEventListener('pagehide', () => stream?.close());
}
async function init() {
  hydrateIcons();
  $('currency').value = currency;
  $('today').textContent = new Date()
    .toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      timeZone: 'Europe/Kyiv',
    })
    .toUpperCase();
  try {
    const [data, geography] = await Promise.all([
      api('/api/bootstrap'),
      fetch('/static/assets/europe.json').then((r) => r.json()),
    ]);
    Object.assign(state, {
      orders: data.orders,
      sources: data.sources,
      vehicles: data.vehicles,
      trips: data.trips,
      positions: data.positions,
      ledger: data.ledger,
      settings: data.settings,
      currencies: data.currencies,
      network: data.network,
      orderRevision: data.order_revision,
    });
    $('vehicle').innerHTML = state.vehicles
      .map((v) => `<option value="${v.id}">${esc(v.name)} · ${esc(v.base)}</option>`)
      .join('');
    roadMap = new RoadMap($('map'), geography, state.network, {
      road: showRoad,
      city: (city) => {
        $('order-search').value = city;
        renderOrders();
        $('orders').scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
      vehicle: (id) => selectVehicle(id),
    });
    roadMap.setMoney(money);
    const form = $('order-form');
    const cities = Object.keys(state.network.cities).sort(
      (a, b) =>
        Number(state.network.cities[b].country === 'UA') -
          Number(state.network.cities[a].country === 'UA') || a.localeCompare(b),
    );
    for (const name of ['a', 'b'])
      form.elements[name].innerHTML =
        '<option value="">Select a city</option>' +
        cities
          .map(
            (city) =>
              `<option value="${city}">${city} · ${state.network.cities[city].country}</option>`,
          )
          .join('');
    bindEvents();
    renderSources();
    renderOrders();
    renderFleet();
    renderPayments();
    renderSettings();
    updateMetrics();
    $('map-cities').textContent =
      Object.values(state.network.cities).filter((c) => c.country === 'UA').length + ' hubs';
    await recalculate();
    connectStream();
  } catch (error) {
    $('global-error').hidden = false;
    $('global-error').textContent =
      'Could not load CargoFlow: ' + error.message + '. Reload to reconnect.';
    console.error(error);
  }
}
init();
