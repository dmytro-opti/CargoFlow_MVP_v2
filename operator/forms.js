import { cargoEquipmentFields, updateHandling, handlingRequest } from '/static/registration.js';
import { workspacePath } from '/static/portal-ui.js';
import {
  $,
  api,
  atlas,
  ctx,
  city,
  currency,
  dialog,
  duration,
  esc,
  fmt,
  goods,
  icon,
  lang,
  money,
  notify,
  option,
  orderType,
  places,
  situations,
  tr,
  vehicleName,
  costLabels,
} from '/static/portal-ui.js';

export function newOrder(onSave) {
  const d = dialog(
    tr('Додати замовлення', 'Add an order'),
    `<div class="seg" style="margin-bottom:15px"><button data-mode="text" class="active">${tr('З повідомлення', 'From a message')}</button><button data-mode="form">${tr('Заповнити форму', 'Order form')}</button></div><div id="from-text" class="flow"><label class="field">${tr('Повідомлення українською або англійською', 'Message in Ukrainian or English')}<textarea id="intake-text" placeholder="Київ → Львів, скло, 800 кг, 8 м³, 42000 грн. Забрати за 6 год, доставити за 36 год."></textarea></label><div class="actions"><button class="text-btn" id="intake-example">${tr('Приклад', 'Try example')}</button><button class="btn primary" id="parse-order">${tr('Розібрати повідомлення', 'Extract details')}</button></div></div><form id="order-form" hidden><p id="parse-notice" class="hint"></p><div class="form-grid"><label class="field">${tr('Номер замовлення', 'Order ID')}<input name="id" maxlength="48" required></label><label class="field">${tr('Що перевозимо', 'Transport type')}<select name="type">${Object.entries(
      goods,
    )
      .map(([k, n]) => option(k, n))
      .join(
        '',
      )}</select></label><label class="field">${tr('Звідки', 'Pickup')}<select name="a">${places('Kyiv')}</select></label><label class="field">${tr('Куди', 'Destination')}<select name="b">${places('Lviv')}</select></label><label class="field">${tr('Маса, кг', 'Weight, kg')}<input name="kg" type="number" min=".01" step="any" required value="800"></label><label class="field">${tr('Об’єм, м³', 'Volume, m³')}<input name="m3" type="number" min=".01" step="any" required value="8"></label><label class="field">${tr('Пасажирів', 'Passengers')}<input name="passengers" type="number" min="1" max="64" value="2" required></label><label class="field">${tr('Робота електрика, год', 'Electrician hours')}<input name="service_hours" type="number" min=".1" step="any" value="2" required></label><label class="field">${tr('Дохід за замовлення', 'Order revenue')}<input name="amount" type="number" step="any" min=".01" required></label><label class="field">${tr('Валюта', 'Currency')}<select name="currency">${Object.keys(
      ctx.fx.rates,
    )
      .map((k) => option(k, k, k === currency))
      .join('')}</select></label>${[
      ['early', 0, tr('Забрати від, год', 'Pickup from, hours')],
      ['late', 48, tr('Забрати до, год', 'Pickup by, hours')],
      ['due', 96, tr('Доставити до, год', 'Deliver by, hours')],
    ]
      .map(
        ([k, v, l]) =>
          `<label class="field">${l}<input name="${k}" type="number" min="0" step="any" value="${v}" required></label>`,
      )
      .join(
        '',
      )}</div>${cargoEquipmentFields()}<p class="hint">${tr('Часові вікна відлічуються від початку рейсу.', 'Time windows start at trip departure.')}</p><button class="btn primary" type="submit">${tr('Додати на біржу', 'Add to exchange')}</button></form><p id="op-form-error" class="form-error" role="alert"></p>`,
  );
  const form = $('order-form'),
    f = form.elements;
  f.id.value = 'ORD-' + crypto.randomUUID().slice(0, 8).toUpperCase();
  let source = 'manual',
    text = '';
  function mode(key) {
    form.hidden = key !== 'form';
    $('from-text').hidden = key !== 'text';
    d.querySelectorAll('[data-mode]').forEach((x) =>
      x.classList.toggle('active', x.dataset.mode === key),
    );
  }
  function type() {
    updateHandling(form, !['passengers', 'service'].includes(f.type.value));
    for (const k of ['kg', 'm3', 'passengers', 'service_hours']) {
      const visible =
        f.type.value === 'service'
          ? k === 'service_hours'
          : f.type.value === 'passengers'
            ? k === 'passengers'
            : ['kg', 'm3'].includes(k);
      f[k].disabled = !visible;
      f[k].closest('label').hidden = !visible;
    }
  }
  type();
  f.type.onchange = f.need_lift.onchange = f.kg.oninput = type;
  d.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => mode(b.dataset.mode)));
  $('intake-example').onclick = () =>
    ($('intake-text').value = tr(
      'Київ → Львів, скло, 800 кг, 8 м³, 42000 грн. Забрати за 6 год, доставити за 36 год.',
      'Kyiv to Lviv, glass, 800 kg, 8 m3, 42000 UAH. Pickup within 6 h, deliver within 36 h.',
    ));
  $('parse-order').onclick = async () => {
    const b = $('parse-order');
    b.disabled = true;
    try {
      text = $('intake-text').value;
      const r = await api('/api/parse', { text });
      const o = r.order;
      for (const k of [
        'id',
        'a',
        'b',
        'kg',
        'm3',
        'amount',
        'currency',
        'early',
        'late',
        'due',
        'service_hours',
        'passengers',
      ])
        if (o[k] != null) f[k].value = o[k];
      f.type.value =
        o.kind === 'service'
          ? 'service'
          : o.kind === 'passenger'
            ? 'passengers'
            : o.goods || 'general';
      f.need_lift.checked = Boolean(o.lift_load_kg);
      f.lift_load.value = o.lift_load_kg || '';
      f.need_jack.checked = Boolean(o.needs_pallet_jack);
      type();
      source = 'text';
      mode('form');
      $('op-form-error').textContent = '';
      $('parse-notice').textContent = r.missing.length
        ? tr('Доповніть незаповнені поля.', 'Complete the missing fields.')
        : tr('Перевірте дані перед підтвердженням.', 'Review these details before submitting.');
      if (r.warnings.length)
        $('parse-notice').textContent +=
          ' ' +
          tr(
            'Перевірте запропоновані часові вікна та тривалість послуги.',
            'Review the proposed time windows and service duration.',
          );
    } catch (e) {
      $('op-form-error').textContent = e.message;
    } finally {
      b.disabled = false;
    }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    const values = Object.fromEntries(new FormData(form)),
      type = values.type;
    const o = {
      ...values,
      ...handlingRequest(form),
      kind: type === 'passengers' ? 'passenger' : type === 'service' ? 'service' : 'cargo',
      goods: type === 'service' ? 'general' : type,
      skill: type === 'service' ? 'electric' : null,
    };
    for (const key of ['type', 'need_lift', 'need_jack', 'lift_load']) delete o[key];
    for (const k of ['kg', 'm3', 'passengers', 'amount', 'early', 'late', 'due', 'service_hours'])
      o[k] = Number(o[k] || 0);
    try {
      const saved = await api('/api/orders', { order: o, source, text });
      d.close();
      notify(tr('На біржі водіїв', 'Posted to the driver order board') + ' · ' + saved.id);
      await onSave();
    } catch (e) {
      $('op-form-error').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
}
export function fleetConfig(v, onSave) {
  const d = dialog(
    tr('Оснащення автомобіля', 'Vehicle configuration'),
    `<p><b>${esc(vehicleName(v))}</b> · ${esc(v.plate)} · ${esc(city(v.base))}</p><form id="fleet-form" class="flow"><label class="field">${tr('Пасажирських місць без водія', 'Passenger seats, excluding driver')} · ${tr('макс.', 'max.')} ${v.max_seats}<input type="number" name="seats" min="0" max="${v.max_seats}" value="${v.seats}" required></label><label class="field">${tr('Вантажність гідроборта, кг (0 — відсутній)', 'Tail lift capacity, kg (0 if absent)')}<input type="number" step="any" min="0" max="100000" required name="lift" value="${v.tail_lift_kg || 0}"></label><label class="check"><input type="checkbox" name="jack" ${v.pallet_jack ? 'checked' : ''}>${tr('Гідравлічний візок (рокла)', 'Pallet truck')}</label><div class="checks">${(v.supported_goods || v.goods).map((g) => `<label><input type="checkbox" name="goods" value="${g}" ${v.goods.includes(g) ? 'checked' : ''}>${goods[g]}</label>`).join('')}</div><label class="check"><input type="checkbox" name="automatic" ${v.automatic ? 'checked' : ''}>${tr('Автоматично приймати рейси', 'Automatically claim trips')}</label><p class="hint">${tr('Зміна оснащення діє з наступного рейсу. Поточний рейс має збережену конфігурацію.', 'Equipment changes apply from the next trip. The current trip uses its booked configuration.')}</p><button class="btn primary">${tr('Зберегти', 'Save changes')}</button><p class="form-error" role="alert"></p></form><form id="assign-driver" class="flow separated"><label class="field">${tr('Водій цього авто', 'Assigned driver')}<select name="driver" required>${option('', tr('Виберіть водія', 'Select a driver'), !v.driver)}${Object.entries(
      ctx.drivers,
    )
      .map(([id, n]) => option(id, n[lang], v.driver === id))
      .join(
        '',
      )}</select></label><button class="btn light" type="submit">${tr('Призначити водія', 'Assign driver')}</button><p class="form-error" role="alert"></p></form>`,
  );
  const assignment = $('assign-driver');
  assignment.onsubmit = async (e) => {
    e.preventDefault();
    const button = assignment.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/fleet/assignment', {
        driver: assignment.elements.driver.value,
        vehicle_id: v.id,
      });
      d.close();
      await onSave();
    } catch (error) {
      assignment.querySelector('.form-error').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  const form = $('fleet-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      await api('/api/fleet', {
        vehicle_id: v.id,
        changes: {
          seats: form.elements.seats.valueAsNumber,
          tail_lift_kg: form.elements.lift.valueAsNumber,
          pallet_jack: form.elements.jack.checked,
          automatic: form.elements.automatic.checked,
          goods: new FormData(form).getAll('goods'),
        },
      });
      d.close();
      await onSave();
    } catch (e) {
      form.querySelector('.form-error').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  };
}
export function scenarioDialog(sc, onSave) {
  const d = dialog(
    tr('Умови планування', 'Planning settings'),
    `<form id="scenario-form"><div class="form-grid">${[
      [
        'price',
        `${tr('Пальне за літр', 'Fuel per litre')} · ${currency}`,
        +(sc.price * ctx.fx.rates[currency]).toFixed(4),
      ],
      ['toll_factor', tr('Множник платних доріг', 'Toll factor'), sc.toll_factor],
      ['border_factor', tr('Множник часу на кордоні', 'Border delay factor'), sc.border_factor],
      ['min_useful', tr('Мін. корисний пробіг, %', 'Minimum useful travel, %'), sc.min_useful],
    ]
      .map(
        ([k, l, v]) =>
          `<label class="field">${l}<input type="number" name="${k}" min="${k === 'price' ? '.01' : '0'}" max="${k === 'price' ? 100 * ctx.fx.rates[currency] : 100}" step="any" value="${v}" required></label>`,
      )
      .join(
        '',
      )}<label class="field full">${tr('Дорожня ситуація для нових рейсів', 'Traffic scenario for new trips')}<select name="traffic">${[
      ['clear', tr('Вільні дороги', 'Clear roads')],
      ['typical', tr('Звичайний рух', 'Typical traffic')],
      ['busy', tr('Година пік · подвійна затримка', 'Rush hour · double delays')],
    ]
      .map(([k, l]) => option(k, l, k === sc.traffic))
      .join(
        '',
      )}</select></label></div><div class="checks"><label><input type="checkbox" name="return_base" ${sc.return_base ? 'checked' : ''}>${tr('Повернення на базу', 'Return to base')}</label><label><input type="checkbox" name="require_backhaul" ${sc.require_backhaul ? 'checked' : ''}>${tr('Лише оплачуване повернення', 'Paid return required')}</label></div><button class="btn primary">${tr('Застосувати', 'Apply settings')}</button><p class="form-error"></p></form>`,
  );
  const form = $('scenario-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = form.elements;
    const next = {
      price: f.price.valueAsNumber / ctx.fx.rates[currency],
      toll_factor: f.toll_factor.valueAsNumber,
      border_factor: f.border_factor.valueAsNumber,
      min_useful: f.min_useful.valueAsNumber,
      return_base: f.return_base.checked,
      require_backhaul: f.require_backhaul.checked,
      traffic: f.traffic.value,
    };
    try {
      await api('/api/settings', { traffic: next.traffic });
      await onSave(next);
      d.close();
    } catch (e) {
      form.querySelector('.form-error').textContent = e.message;
    }
  };
}
export function roadDialog(e, leg, focus, reverse) {
  const a = leg?.from || e.a,
    b = leg?.to || e.b,
    road = atlas.roads[a + '|' + b];
  const latlng = road.geometry[Math.floor(road.geometry.length / 2)];
  const url = `https://www.openstreetmap.org/#map=13/${latlng[0]}/${latlng[1]}`;
  const d = dialog(
    `${city(a)} → ${city(b)}`,
    `<div class="chips"><span class="chip">${esc(road.refs.slice(0, 3).join(' / ') || tr('Місцева дорога', 'Local road'))}</span> <span class="chip">${fmt(road.km, 2)} ${tr('км', 'km')}</span></div><p>${esc(road.streets.join(' · '))}</p><p class="sub">${tr('Час профілю OSRM', 'OSRM profile time')} ${duration(road.minutes / 60)} · ${tr('знімок карти', 'map snapshot')} ${esc(atlas.retrieved)}</p><a class="text-link" href="${url}" target="_blank" rel="noopener">OpenStreetMap ↗</a><div class="divider"></div><h3>${tr('Умови та кошторис симуляції', 'Simulated conditions and costs')}</h3><span class="chip ${e.delay_minutes ? 'orange' : ''}">${situations[e.incident]} · +${e.delay_minutes} ${tr('хв', 'min')}</span><dl class="data-list">${[
      ['fuel', e.fuel],
      ['wear', e.wear],
      ['driver', e.driver],
      ['tolls', e.toll],
      ['border_fees', e.fee],
    ]
      .map(([k, v]) => `<dt>${costLabels[k]}</dt><dd>${money(v, 2)}</dd>`)
      .join(
        '',
      )}<dt class="total">${tr('Оцінка для порожнього авто', 'Empty vehicle estimate')} · ${esc(city(e.a))} → ${esc(city(e.b))}</dt><dd class="total">${money(e.cost, 2)}</dd>${leg?.cost !== undefined ? `<dt>${tr('Обраний відрізок рейсу', 'Booked trip segment')}</dt><dd><strong>${money(leg.cost, 2)}</strong></dd>` : ''}</dl><div class="actions"><button type="button" id="focus-road" class="btn light sm">${tr('Наблизити дорогу', 'Zoom to road')}</button><button type="button" id="reverse-road" class="btn light sm">${tr('Зворотний напрямок', 'Reverse direction')}</button></div>`,
  );
  $('focus-road').onclick = () => {
    d.close();
    focus();
  };
  $('reverse-road').onclick = reverse;
}
export function routeDialog(r, result) {
  if (!r) return;
  const timeline = {
    assignment: tr('Початок замовлення', 'Order begins'),
    pickup: tr('Завантаження', 'Pickup'),
    delivered: tr('Доставлено', 'Delivered'),
    refuel: tr('Заправка', 'Refuel'),
    sleep: tr('Добовий відпочинок', 'Daily rest'),
    break: tr('Перерва', 'Driving break'),
    wait: tr('Очікування', 'Waiting'),
  };
  dialog(
    tr('Економіка рейсу', 'Trip economics'),
    `<p>${esc(r.orders.join(' → '))}</p><div class="between"><div><small>${tr('Дохід', 'Revenue')}</small><h3>${money(r.revenue, 2)}</h3></div><div><small>${tr('Чистий прибуток', 'Net profit')}</small><h3>${money(r.profit, 2)}</h3></div></div><p class="sub">${fmt(r.km, 1)} ${tr('км', 'km')} · ${duration(r.hours)} · ${fmt(r.useful_pct, 1)}% ${tr('корисного пробігу', 'useful travel')}</p><dl class="data-list">${Object.entries(
      r.costs,
    )
      .map(([k, v]) => `<dt>${costLabels[k]}</dt><dd>${money(v, 2)}</dd>`)
      .join('')}</dl>${
      result
        ? `<h3>${tr('Порівняння стратегій', 'Strategy comparison')}</h3><dl class="data-list">${[
            ['baseline', tr('Перше замовлення', 'First order')],
            ['best2', tr('Два замовлення', 'Two orders')],
            ['best3', tr('Три замовлення', 'Three orders')],
          ]
            .map(
              ([key, l]) =>
                `<dt>${l}</dt><dd>${result[key] ? money(result[key].profit) : '—'}</dd>`,
            )
            .join('')}</dl>`
        : ''
    }<details><summary>${tr('Події та час від виїзду', 'Timeline from departure')}</summary><ul class="rowlist timeline">${[
      ...r.events,
    ]
      .sort((a, b) => a.end - b.end)
      .map(
        (e) =>
          `<li><span>${e.km ? `${esc(city(e.from))} → ${esc(city(e.to))} · ${fmt(e.km, 1)} ${tr('км', 'km')}` : e.type === 'incident' ? situations[e.kind] : `${timeline[e.type] || esc(e.type)} ${esc(e.id || e.for_order || '')}`}</span><small>${duration(e.end)}</small></li>`,
      )
      .join(
        '',
      )}</ul></details><p><a class="text-link" href="${workspacePath('/technical')}?lang=${lang}">${tr('Формули та приклад розрахунку', 'Formulas and worked example')} ↗</a></p>`,
  );
}
export function fxDialog(onUpdate) {
  const fx = ctx.fx;
  dialog(
    tr('Курси валют', 'Exchange rates'),
    `<p>${tr('Курс НБУ', 'NBU reference rate')} · ${esc(fx.date)}</p><dl class="data-list">${Object.entries(
      fx.rates,
    )
      .map(([k, n]) => `<dt>1 EUR</dt><dd>${fmt(n, 5)} ${k}</dd>`)
      .join(
        '',
      )}</dl><a class="text-link" href="https://bank.gov.ua/ua/markets/exchangerates" target="_blank" rel="noopener">${tr('Джерело · НБУ', 'Source · NBU')} ↗</a><p class="hint">${tr('Використовується останній доступний знімок. Прийняті замовлення зберігають суму в євро.', 'The latest available snapshot is used. Accepted orders retain their euro value.')}</p><button class="btn light" id="fetch-rates" data-staff-only>${tr('Оновити курс', 'Refresh rates')}</button>`,
  );
  $('fetch-rates').onclick = async () => {
    const b = $('fetch-rates');
    b.disabled = true;
    try {
      ctx.fx = await api('/api/currencies/refresh', {});
      fxDialog(onUpdate);
      onUpdate();
      if (ctx.fx.warning)
        notify(
          tr(
            'Джерело недоступне. Використано збережений курс.',
            'Provider unavailable. Using saved rates.',
          ),
        );
    } finally {
      b.disabled = false;
    }
  };
}
