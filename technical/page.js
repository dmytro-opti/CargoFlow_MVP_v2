import {
  $,
  amount,
  atlas,
  boot,
  city,
  costLabels,
  duration,
  esc,
  fmt,
  icon,
  lang,
  money,
  showFatal,
  tr,
} from '/static/portal-ui.js';
import { api } from '/static/portal-ui.js';
const sections = [
  ['data', tr('Джерела даних', 'Data sources')],
  ['loads', tr('Сумісність', 'Compatibility')],
  ['economics', tr('Дохід і прибуток', 'Revenue and profit')],
  ['search', tr('Пошук маршруту', 'Route search')],
  ['backhaul', tr('Рекомендації та зворотний вантаж', 'Driver ranking and return loads')],
  ['extra', tr('Попутні зупинки', 'Along-route stops')],
  ['example', tr('Числовий приклад', 'Worked example')],
];
let data;
function section(id, html) {
  return `<section id="${id}" class="panel padded"><h2>${sections.find((s) => s[0] === id)[1]}</h2>${html}</section>`;
}
function render() {
  const r = data.route,
    o = data.order,
    v = data.vehicle,
    road = atlas.roads[o.a + '|' + o.b];
  const attribution = `<a class="text-link" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap / ODbL</a>`;
  $('app').innerHTML =
    `<div class="section-intro"><div><h1>${tr('Як CargoFlow розраховує рейс', 'How CargoFlow plans a trip')}</h1><p class="lead">${tr('Від геометрії дороги й місткості авто до прибутку та оплати за завершену доставку.', 'From road geometry and vehicle capacity to profit and settlement for a delivered order.')}</p></div></div><div class="method-layout"><nav class="panel padded method-nav">${sections.map(([k, n]) => `<a href="#${k}">${n}</a>`).join('')}</nav><div class="stack method-body">` +
    section(
      'data',
      `<dl class="data-list"><dt>${tr('Мапа і села', 'Map and villages')}</dt><dd>${attribution}</dd><dt>${tr('Локальна карта Вінниччини', 'Offline Vinnytsia map')}</dt><dd><a class="text-link" href="https://download.openstreetmap.fr/extracts/europe/ukraine/" target="_blank" rel="noopener">OpenStreetMap France</a></dd><dt>${tr('Дорожній профіль', 'Road profile')}</dt><dd><a class="text-link" href="https://project-osrm.org/docs/v5.24.0/api/" target="_blank" rel="noopener">OSRM · driving</a></dd><dt>${tr('Збережено', 'Snapshot retrieved')}</dt><dd>${esc(atlas.retrieved)}</dd><dt>${tr('Кількість напрямків', 'Directed roads')}</dt><dd>${Object.keys(atlas.roads).length}</dd><dt>${tr('Обмінні курси', 'Reference FX')}</dt><dd><a class="text-link" href="https://bank.gov.ua/ua/markets/exchangerates" target="_blank" rel="noopener">${tr('НБУ', 'NBU')} · ${esc(data.fx.date)}</a></dd></dl><p>${tr('Для кожного напрямку збережено власну довжину, лінію дороги, назви вулиць та час автомобільного профілю OSRM. Маркер інтерполюється за пройденою відстанню вздовж цієї лінії та зупиняється під час очікування.', 'Each direction has its own distance, road shape, street names and OSRM car-profile time. Vehicle markers interpolate along that line by distance travelled and stop during waits.')}</p><p class="hint">${tr('Публічні точки реальні. Замовлення, водії, оснащення, ціни, стан доріг та платежі є демонстраційними. Профіль легкового авто не перевіряє обмеження для вантажівок.', 'The mapped places are real. Jobs, drivers, vehicle configurations, road conditions, prices and settlements are simulated. The car routing profile does not check truck restrictions.')}</p>`,
    ) +
    section(
      'loads',
      `<p>${tr('Скло потребує відповідного кріплення, електроніка — відповідного оснащення. Перевіряємо масу й об’єм кожного вантажу. Для окремого вантажного рейсу авто від 12 т потребує щонайменше 60% заповнення за масою або об’ємом. Для авто від 3,5 до 12 т поріг становить 10%, а від 1 до 3,5 т — 8%. Якщо потрібен гідроборт, його вантажність має покривати масу найважчого місця. Вимога до рокли перевіряється окремо. Для пасажирського замовлення перевіряємо дозволений вид перевезення та кількість пасажирських місць без водія. Для сервісного виклику потрібен електрик.', 'Glass requires a fitted rack and electronics require suitable equipment. Cargo must fit by weight and volume. Dedicated cargo legs require at least 60% fill by weight or body space for vehicles rated at 12 t and above, 10% from 3.5 t, and 8% from 1 t. A requested tail lift must support the heaviest individual item. A pallet truck request requires that fitting on the vehicle. Passenger jobs require passenger transport capability and enough seats, excluding the driver. Service calls require the electrician skill.')}</p><div class="formula">ρ = max(kg / kgₘₐₓ, m³ / m³ₘₐₓ)<br>ρₚ = ${tr('пасажири / місця', 'passengers / seats')}</div><p class="hint">${tr('Замовлення виконуються послідовно. Заброньоване оснащення зберігається для всього рейсу.', 'Orders are served sequentially. Vehicle fittings are recorded at departure for the whole trip.')}</p>`,
    ) +
    section(
      'economics',
      `<p>${tr('Суму замовлення ділимо на кількість одиниць його валюти за 1 EUR. Це фіксує дохід у євро в момент створення. Витрати та прибуток можна переглянути в обраній валюті.', 'Divide the original fare by the currency units per euro. This locks order revenue in EUR when it is created. Costs and profit can then be displayed in the selected currency.')}</p><div class="formula">R = Σ amountᵢ / FXᵢ<br>L = Σ dₑ × [l₀ + (l₁ − l₀) × ρₑ] / 100<br>C = L × p + 12 × T + Σ dₑ × w + F + Q + 20 × n<br>Π = R − C</div><p>${tr('d — кілометри, l₀ і l₁ — витрата порожнього та повного авто в л/100 км, p — EUR за літр, T — усі години рейсу разом із затримками та відпочинком. w — знос на км, F — прикордонні збори, Q — дорожні тарифи, n — кількість замовлень. Платні відрізки в моделі коштують 0,035 EUR/км з поправкою на клас авто й множник платних доріг.', 'd is distance in km, l₀ and l₁ are empty and fully loaded consumption in L/100 km, p is EUR per litre, and T is trip time including delays and rest. w is wear per km, F covers border fees, Q covers tolls, and n is the order count. Modelled toll roads charge €0.035/km times the vehicle class and scenario factors.')}</p><p>${tr('Дохід у платіжному журналі зростає після події доставки. Унікальний номер замовлення захищає від повторного зарахування.', 'The received-revenue ledger increases at the delivery event. A unique order ID prevents a second settlement.')}</p><h3>${tr('Тариф клієнта в EUR', 'Customer quote in EUR')}</h3><div class="formula">${tr('Вантаж', 'Freight')} = 40 + d × (0.68 + 0.00008 kg + 0.006 m³) × k<br>${tr('Пасажири', 'Passengers')} = 46 + d × (0.42 + 0.18 × ${tr('пасажири', 'passengers')})<br>${tr('Сервіс', 'Service')} = 35 + 0.60 d + 14 × ${tr('години роботи', 'service hours')}</div><p class="hint">${tr('Для ціни береться найкоротша за відстанню послідовність доступних доріг. k дорівнює 1 для звичайного вантажу, 1,35 для скла та 1,20 для електроніки.', 'The quote uses the shortest-distance path in the saved network. k is 1 for general freight, 1.35 for glass and 1.20 for electronics.')}</p>`,
    ) +
    section(
      'search',
      `<p>${tr('Алгоритм Дейкстри мінімізує оцінку вартості дороги між зупинками. Вага ребра включає пальне порожнього авто, знос, тарифи, збори й оплату часу руху та затримок. Час руху — довше з двох значень: профіль OSRM або відстань при 65 км/год.', 'Dijkstra’s algorithm minimizes an estimated road cost between stops. Edge weights include empty-vehicle fuel, wear, tolls, fees and paid driving and delay time. Driving time is the larger of OSRM profile time and distance divided by 65 km/h.')}</p><p>${tr('Для кожного авто перевіряємо послідовності з двох і трьох замовлень. До 16 сумісних заявок перебираємо всі допустимі продовження. Для більшого набору після кожного кроку зберігаємо 32 найкращі часткові плани. Понад 32 сумісні заявки для кожного префікса перевіряємо до восьми допустимих продовжень, починаючи з найближчих точок завантаження. Остаточний порядок — більший прибуток, менше порожніх кілометрів, коротший час. Для водія також доступні окремі прибуткові замовлення.', 'For each vehicle we evaluate two- and three-order sequences. With up to 16 compatible orders, we explore all feasible extensions. For larger sets, each search step keeps the 32 highest-profit partial plans. Above 32 compatible orders, we keep up to eight feasible extensions per partial plan, starting with nearby pickups. Final ranking prefers higher profit, then fewer empty kilometres and shorter time. Drivers also receive profitable single-job offers.')}</p><p class="hint">${tr('Це обмежений пошук для окремого авто. Автодиспетчер атомарно резервує доступні замовлення. Глобальний оптимум для всього парку не гарантується.', 'This is a bounded per-vehicle search. Agents reserve available orders atomically. Fleet-wide global optimality is not guaranteed.')}</p>`,
    ) +
    section(
      'backhaul',
      `<p>${tr(
        'Вільному водію пропонуємо сумісні рейси за чистим прибутком. Для зворотної заявки пункт доставки має бути ближчим до бази за пункт завантаження. Для кожної прямої заявки окремо перевіряємо до чотирьох повернень із найменшим очікуваним порожнім перегоном. За рівного пробігу спочатку перевіряємо дорожчу заявку. Повторний розрахунок за реальною геометрією враховує вантажність, строки, час відпочинку й під’їзд.',
        'An idle driver sees feasible trips ranked by net profit. A return order must deliver closer to base than its pickup. For each outbound job we separately test up to four connections with the shortest estimated empty travel, checking the higher fare first for equal distance. We simulate those routes with the actual road geometry, capacity, time windows, breaks and travel to pickup.',
      )}</p>
      <div class="formula">ΔΠ = Π(A + B) − Π(A)<br>ΔE = E(A) − E(A + B)</div>
      <p>${tr(
        'E — увесь порожній пробіг, включно з під’їздом і поверненням на базу. Позначку даємо лише коли ΔΠ та ΔE додатні. У рейсі замовлення на повернення має йти після останньої доставки. Додаткові зупинки порівнюємо за приростом прибутку. Умови повторно перевіряються під час прийняття.',
        'E counts all empty kilometres, including repositioning and the final drive home. Both differences must be positive for the Paid return label. On an active trip, a return load follows the final committed delivery. Additional stops rank by marginal profit. Acceptance checks the route and availability again.',
      )}</p>
      <h3>${esc(city(o.a))} → ${esc(city(o.b))} → ${esc(city(o.a))}</h3>
      <p>${tr('До доставки електроніки додаємо зворотну за', 'Add a return electronics delivery priced at')} ${amount(data.return_example.order.amount, o.currency)}.</p>
      <dl class="data-list"><dt>${tr('Лише туди · прибуток / порожні км', 'Outbound only · profit / empty km')}</dt><dd>${money(r.profit, 2)} / ${fmt(r.empty_km, 1)} km</dd>
      <dt>${tr('З вантажем назад · прибуток / порожні км', 'With return load · profit / empty km')}</dt><dd>${money(data.return_example.route.profit, 2)} / ${fmt(data.return_example.route.empty_km, 1)} km</dd>
      <dt class="total">${tr('Додатковий прибуток · пробіг заощаджено', 'Extra profit · empty distance saved')}</dt><dd class="total">+${money(data.return_example.comparison.extra_profit, 2)} · ${fmt(data.return_example.comparison.empty_saved, 1)} km</dd></dl>`,
    ) +
    section(
      'extra',
      `<div class="formula">ΔΠ = Π(new) − Π(booked)<br>Δd ≤ max(12, min(60, 0.20 × d_remaining)) km</div><p>${tr('Перевіряємо місця вставки після розпочатих замовлень. Попередні відрізки, вже пройдені водієм, мають співпадати. Зберігаємо тільки додатний приріст прибутку за дотримання строків, місткості й правил повернення. Під час підтвердження перевірка виконується ще раз.', 'We test insertion positions after started assignments and require the travelled road prefix to match. Offers must add profit, stay within the detour bound, and satisfy capacity, deadlines and return rules. Acceptance rechecks the offer against the current position.')}</p><p>${tr('Сценарії руху додають відтворювані затримки на окремих дорогах. Повідомлення водія зупиняє поточну симуляцію на вказану кількість хвилин. Прогноз прибуття зсувається, а витрати водія зростають на 12 EUR за годину затримки.', 'Traffic scenarios add reproducible delays on selected roads. A driver report holds the vehicle in its current position for the reported minutes. Arrival estimates move later and driver costs rise by €12 per hour of delay.')}</p>`,
    ) +
    section(
      'example',
      `<h3>${esc(city(o.a))} → ${esc(city(o.b))}</h3><p>${tr('Демонстраційна доставка електроніки з поверненням на вокзал.', 'Example electronics delivery with a return to the station.')} ${fmt(o.kg)} ${tr('кг', 'kg')} · ${fmt(o.m3, 1)} м³ · ${esc(v.name)}</p><p class="sub">${esc(road.refs.join(' / '))} · ${fmt(road.km, 3)} ${tr('км в один бік', 'km outbound')} · ${tr('Пальне', 'Fuel')} 1.60 EUR/${tr('л', 'L')}</p><dl class="data-list"><dt>${tr('Ціна замовлення', 'Original fare')}</dt><dd>${amount(o.amount, o.currency, 2)}</dd><dt>${tr('Дохід за курсом', 'Converted revenue')}</dt><dd>${money(r.revenue, 2)}</dd><dt>${tr('Пробіг з поверненням', 'Round-trip distance')}</dt><dd>${fmt(r.km, 2)} ${tr('км', 'km')}</dd><dt>${tr('Час і пальне', 'Time and fuel')}</dt><dd>${duration(r.hours)} · ${fmt(r.liters, 2)} ${tr('л', 'L')}</dd>${Object.entries(
        r.costs,
      )
        .map(([k, x]) => `<dt>${costLabels[k]}</dt><dd>${money(x, 2)}</dd>`)
        .join(
          '',
        )}<dt class="total">${tr('Чистий прибуток', 'Net profit')}</dt><dd class="total">${money(r.profit, 2)}</dd></dl><p class="hint">${tr('Приклад розраховано тим самим сервісом, що й рейси. Суми статей округлено для відображення.', 'These values come from the dispatch engine. Each displayed cost component is rounded.')}</p>`,
    ) +
    `</div></div>`;
}
async function init() {
  await boot('technical');
  data = await api('/api/method');
  render();
  document.addEventListener('currencychange', render);
  $('app').removeAttribute('aria-busy');
}
init().catch(showFatal);
