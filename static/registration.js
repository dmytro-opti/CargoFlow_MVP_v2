import { $, api, dialog, esc, goods, option, places, tr } from './portal-ui.js';

const typeNames = {
  van: tr('Фургон', 'Van'),
  truck: tr('Вантажівка', 'Rigid truck'),
  tractor: tr('Тягач', 'Tractor unit'),
  minibus: tr('Мікроавтобус', 'Minibus'),
  car: tr('Легкове авто', 'Car'),
};
const capacities = {
  van: [1200, 12, 0],
  truck: [8000, 40, 0],
  tractor: [22000, 90, 0],
  minibus: [450, 3, 8],
  car: [300, 1.5, 3],
};
export function registerFleet(done, vehicleOnly = false) {
  const d = dialog(
    tr('Реєстрація', 'Registration'),
    `<form id="registration-form" class="flow">
  <label class="field">${tr('Що реєструємо', 'Register')}<select name="mode">${option('both', tr('Водія з автомобілем', 'Driver and vehicle'))}${option('driver', tr('Лише водія', 'Driver only'))}${option('vehicle', tr('Лише автомобіль', 'Vehicle only'))}</select></label>
  <fieldset id="driver-fields"><legend>${tr('Водій', 'Driver')}</legend><label class="field">${tr('Ім’я та прізвище', 'Full name')}<input name="name" autocomplete="name" maxlength="80" required></label></fieldset>
  <fieldset id="vehicle-fields"><legend>${tr('Автомобіль', 'Vehicle')}</legend><div class="form-grid">
  <label class="field">${tr('Тип автомобіля', 'Vehicle type')}<select name="type">${Object.entries(
    typeNames,
  )
    .map(([v, n]) => option(v, n))
    .join('')}</select></label>
  <label class="field">${tr('Реєстраційний номер', 'Number plate')}<input name="plate" placeholder="AB 1234 KT" maxlength="20" required></label>
  <label class="field">${tr('Марка й модель', 'Make and model')}<input name="model" placeholder="Iveco Daily" maxlength="80" required></label>
  <label class="field">${tr('База', 'Home base')}<select name="base">${places('Vinnytsia')}</select></label>
  <label class="field">${tr('Вантажність, кг', 'Payload, kg')}<input type="number" step="any" min="0" max="100000" name="kg" value="1200" required></label>
  <label class="field">${tr('Об’єм кузова, м³', 'Cargo volume, m³')}<input type="number" step="any" min="0" max="1000" name="m3" value="12" required></label>
  <label class="field">${tr('Пасажирських місць без водія', 'Passenger seats, excluding driver')}<input type="number" min="0" max="64" name="seats" value="0" required></label></div>
  <p class="form-label">${tr('Що можна перевозити', 'Supported loads')}</p><div class="checks">${['general', 'glass', 'electronics', 'passengers'].map((k) => `<label><input type="checkbox" name="goods" value="${k}" ${k === 'general' ? 'checked' : ''}>${esc(goods[k])}</label>`).join('')}</div>
  <p class="form-label">${tr('Обладнання для завантаження', 'Loading equipment')}</p><div class="checks"><label><input type="checkbox" name="has_lift">${tr('Гідроборт', 'Hydraulic tail lift')}</label><label><input type="checkbox" name="jack">${tr('Гідравлічний візок (рокла)', 'Pallet truck')}</label></div>
  <label class="field" id="lift-rating" hidden>${tr('Вантажність гідроборта, кг', 'Tail lift capacity, kg')}<input name="lift" type="number" min="1" max="100000" step="any" value="750" disabled required></label></fieldset>
  <p class="hint" id="registration-hint"></p><p class="form-error" role="alert"></p>
  <button class="btn primary" type="submit">${tr('Зареєструвати', 'Register')}</button></form>`,
  );
  const form = $('registration-form'),
    f = form.elements;
  if (vehicleOnly) {
    f.mode.value = 'vehicle';
    f.mode.closest('label').hidden = true;
  }
  let requestId = crypto.randomUUID();
  function options() {
    for (const [id, hidden] of [
      ['driver-fields', f.mode.value === 'vehicle'],
      ['vehicle-fields', f.mode.value === 'driver'],
    ]) {
      $(id).hidden = hidden;
      $(id).disabled = hidden;
    }
    $('lift-rating').hidden = !f.has_lift.checked;
    f.lift.disabled = !f.has_lift.checked;
    $('registration-hint').textContent = {
      both: tr(
        'Авто закріпиться за новим водієм. Рейс можна вибрати в кабінеті водія.',
        'This vehicle will be assigned to the new driver. Choose a trip in the driver workspace.',
      ),
      driver: tr(
        'Після реєстрації виберіть вільне незакріплене авто або зареєструйте нове.',
        'Then choose an unassigned vehicle or register a new one.',
      ),
      vehicle: vehicleOnly
        ? tr(
            'Перше авто автоматично закріпиться за вами. Інше можна обрати через «Змінити авто».',
            'Your first vehicle is assigned to you. Select a replacement under Change vehicle.',
          )
        : tr(
            'Авто буде доступне для призначення водієві.',
            'The vehicle will be available for assignment.',
          ),
    }[f.mode.value];
  }
  f.mode.onchange = options;
  f.has_lift.onchange = options;
  f.type.onchange = () => {
    [f.kg.value, f.m3.value, f.seats.value] = capacities[f.type.value];
    form.querySelector('[value="passengers"]').checked = +f.seats.value > 0;
  };
  form.oninput = () => {
    requestId = crypto.randomUUID();
    form.querySelector('.form-error').textContent = '';
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type=submit]');
    button.disabled = true;
    try {
      const changes = { request_id: requestId };
      if (f.mode.value !== 'vehicle') changes.driver = { name: f.name.value };
      if (f.mode.value !== 'driver')
        changes.vehicle = {
          type: f.type.value,
          name: f.model.value,
          plate: f.plate.value,
          base: f.base.value,
          kg: f.kg.valueAsNumber,
          m3: f.m3.valueAsNumber,
          seats: f.seats.valueAsNumber,
          goods: [...form.querySelectorAll('[name=goods]:checked')].map((x) => x.value),
          tail_lift_kg: f.has_lift.checked ? f.lift.valueAsNumber : 0,
          pallet_jack: f.jack.checked,
        };
      const result = await api('/api/registrations', changes);
      d.close();
      await done(result);
    } catch (error) {
      form.querySelector('.form-error').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
  options();
}

export function cargoEquipmentFields() {
  return `<fieldset class="cargo-handling full"><legend>${tr('Умови завантаження', 'Loading requirements')}</legend>
  <div class="checks"><label><input name="need_lift" type="checkbox">${tr('Потрібен гідроборт', 'Tail lift required')}</label><label><input name="need_jack" type="checkbox">${tr('Потрібна рокла', 'Pallet truck required')}</label></div>
  <label class="field" hidden>${tr('Маса найважчого місця, кг', 'Heaviest lifted item, kg')}<input name="lift_load" type="number" step="any" min=".01" disabled required></label></fieldset>`;
}
export function updateHandling(form, isCargo) {
  const group = form.querySelector('.cargo-handling'),
    f = form.elements;
  group.hidden = group.disabled = !isCargo;
  const show = isCargo && f.need_lift.checked;
  f.lift_load.closest('label').hidden = !show;
  f.lift_load.disabled = !show;
  if (show) {
    f.lift_load.max = f.kg.value;
    if (!f.lift_load.value) f.lift_load.value = f.kg.value;
  }
}
export function handlingRequest(form) {
  const f = form.elements,
    enabled = !form.querySelector('.cargo-handling').disabled;
  return {
    lift_load_kg: enabled && f.need_lift.checked ? f.lift_load.valueAsNumber : 0,
    needs_pallet_jack: enabled && f.need_jack.checked,
  };
}
