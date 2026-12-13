const byId = (id) => document.getElementById(id);
const number = (value, digits = 0) =>
  value.toLocaleString('uk-UA', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
const euros = (value) => number(value, 2) + ' €';
let model, pending, timer;
const groups = {
  courier: 'Кур’єрські авто',
  van: 'Фургони',
  rigid: 'Вантажівки',
  passenger: 'Пасажирські авто',
  semi: 'Тягачі',
};

function populateFleet(fleet) {
  const select = byId('tractor');
  const chosen = select.value;
  select.replaceChildren();
  for (const [key, title] of Object.entries(groups)) {
    const vehicles = fleet.filter((v) => v.group === key);
    const group = document.createElement('optgroup');
    group.label = title;
    for (const v of vehicles)
      group.append(new Option(v.name + ' · ' + v.origin + ' — ' + v.destination, v.id));
    select.append(group);
    const button = document.createElement('button');
    button.type = 'button';
    const label = document.createElement('strong');
    label.textContent = title + ' ↘';
    const count = document.createElement('small');
    count.textContent = 'У парку · ' + vehicles.length;
    button.append(label, count);
    button.addEventListener('click', () => {
      select.value = vehicles[0].id;
      schedule();
      location.hash = 'economics';
      select.focus({ preventScroll: true });
    });
    byId('fleet-types').append(button);
  }
  select.value = chosen;
}

function render() {
  if (!model) return;
  const { vehicle, loads, empty, paired } = model;
  const option = byId('controls').elements.return.value;
  const route = model[option];
  const [outbound] = loads;
  const passengers = outbound.kind === 'passenger';
  const c = route.costs;
  const totalMinutes = Math.round(route.hours * 60);
  byId('profit').textContent = euros(route.profit);
  byId('route-name').textContent =
    vehicle.name + ' · ' + outbound.origin + ' → ' + outbound.destination + ' → ' + outbound.origin;
  byId('revenue').textContent = euros(route.revenue);
  byId('expenses').textContent = euros(route.revenue - route.profit);
  byId('empty-km').textContent = number(route.empty_km, 1) + ' км';
  byId('hours').textContent = Math.floor(totalMinutes / 60) + ' год ' + (totalMinutes % 60) + ' хв';
  byId('gain').textContent =
    (passengers ? 'Зворотний трансфер додає ' : 'Зворотний вантаж додає ') +
    euros(paired.profit - empty.profit) +
    ' прибутку та заміщує ' +
    number(empty.empty_km - paired.empty_km, 1) +
    ' км порожнього пробігу.';
  byId('fare-basis').textContent = passengers
    ? 'Для трансферу ціна у євро залежить від дорожньої відстані d (км) та кількості пасажирів n.'
    : 'Вантажний тариф у євро залежить від дорожньої відстані d (км), маси m (кг), об’єму V (м³) і коефіцієнта вантажу k.';
  byId('fare-formula').textContent = passengers
    ? '46 + d × (0,42 + 0,18 × n)'
    : '40 + k × d × (0,68 + 0,00008 × m + 0,006 × V)';
  byId('fare-terms').textContent = passengers
    ? 'Базова ставка — 46 € за заявку. Розрахунок першого плеча з обраною кількістю місць'
    : 'У моделі k = 1 для звичайного вантажу, 1,20 для електроніки та 1,35 для скла. Розрахунок першого плеча';
  const substitution = passengers
    ? '46 + ' + number(outbound.km, 3) + ' × (0,42 + 0,18 × ' + outbound.passengers + ')'
    : '40 + ' +
      number(outbound.factor, 2) +
      ' × ' +
      number(outbound.km, 3) +
      ' × (0,68 + 0,00008 × ' +
      number(outbound.kg) +
      ' + 0,006 × ' +
      number(outbound.m3, Number.isInteger(outbound.m3) ? 0 : 2) +
      ')';
  byId('fare-example').textContent =
    outbound.id + ' · ' + substitution + ' = ' + euros(outbound.fare);
  byId('map-date').textContent = model.map_date.split('-').reverse().join('.');
  byId('fuel-math').textContent =
    'Для ' +
    vehicle.name +
    ' норма становить від ' +
    number(vehicle.empty, Number.isInteger(vehicle.empty) ? 0 : 1) +
    ' до ' +
    number(vehicle.loaded, Number.isInteger(vehicle.loaded) ? 0 : 1) +
    ' л/100 км. ' +
    (passengers
      ? 'Норму пального збільшуємо пропорційно частці зайнятих пасажирських місць.'
      : 'На кожній ділянці норму пального збільшуємо пропорційно більшій із двох часток завантаження за масою та об’ємом.');
  const rows = [
    ['Пальне · ' + number(route.liters, 2) + ' л', c.fuel],
    ['Час водія · ' + number(route.hours, 2) + ' год', c.driver],
    ['Знос · ' + number(route.km, 1) + ' км × ' + euros(vehicle.wear) + '/км', c.wear],
    ['Дорожні збори', c.tolls],
    ['Збори на кордоні', c.border_fees],
    ['Обробка замовлень', c.handling],
  ];
  byId('costs').replaceChildren(
    ...rows.map(([label, amount]) => {
      const row = document.createElement('div');
      const name = document.createElement('dt');
      const value = document.createElement('dd');
      name.textContent = label;
      value.textContent = euros(amount);
      row.append(name, value);
      return row;
    }),
  );
}

async function calculate() {
  const request = new AbortController();
  pending = request;
  const query = new URLSearchParams({
    vehicle: byId('tractor').value,
    price: byId('price').value,
    traffic: byId('traffic').value,
  });
  try {
    const response = await fetch('/api/presentation?' + query, { signal: request.signal });
    if (!response.ok) throw new Error();
    const next = await response.json();
    if (request.signal.aborted) return;
    model = next;
    if (!byId('fleet-types').childElementCount) populateFleet(model.fleet);
    render();
    byId('result').hidden = false;
    byId('calc-status').textContent = '';
    if (query.get('vehicle') === 'SEMI') {
      const o = model.loads[0];
      byId('chart-fill').textContent = number(o.fill * 100, 1) + '%';
      byId('chart-load').textContent = number(o.kg / 1000, 1) + ' т · ' + number(o.m3) + ' м³';
      byId('chart-bar').style.setProperty('--fill', o.fill * 100 + '%');
    }
  } catch (error) {
    if (error.name === 'AbortError') return;
    model = null;
    byId('result').hidden = true;
    byId('fare-example').textContent = '';
    byId('costs').replaceChildren();
    byId('fuel-math').textContent = '';
    byId('calc-status').textContent =
      'Не вдалося завантажити розрахунок. Перевірте з’єднання та спробуйте ще раз.';
    byId('retry').hidden = false;
  } finally {
    if (!request.signal.aborted) byId('result').setAttribute('aria-busy', 'false');
  }
}

function schedule(delay = 0) {
  pending?.abort();
  clearTimeout(timer);
  byId('fuel-price').textContent = number(Number(byId('price').value), 2);
  byId('result').setAttribute('aria-busy', 'true');
  byId('retry').hidden = true;
  timer = setTimeout(calculate, delay);
}

byId('controls').addEventListener('submit', (event) => event.preventDefault());
byId('tractor').addEventListener('change', () => schedule());
byId('traffic').addEventListener('change', () => schedule());
byId('price').addEventListener('input', () => schedule(100));
for (const radio of byId('controls').elements.return) radio.addEventListener('change', render);
byId('retry').addEventListener('click', () => schedule());
const sections = [...document.querySelectorAll('.mast nav a')];
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of sections) {
        if (link.hash === '#' + entry.target.id) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
  },
  { rootMargin: '-10% 0px -65% 0px' },
);
for (const link of sections) observer.observe(document.querySelector(link.hash));
observer.observe(document.querySelector('.cover'));
schedule();
