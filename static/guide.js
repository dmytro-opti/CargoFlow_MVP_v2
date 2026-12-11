export function showGuide(role, tr, dialog) {
  const content = {
    operator: [
      [
        tr('Підготуйте автопарк', 'Set up the fleet'),
        tr(
          'У блоці «Автопарк» відкрийте реєстрацію. Додайте водія та авто разом або окремо. Укажіть базу, вантажність, місця й оснащення. Для гідроборта введіть його вантажність у кілограмах.',
          'Open Registration in Fleet. Add a driver and vehicle together or separately. Enter the base, payload, seats and equipment. For a tail lift, enter its rated capacity in kilograms.',
        ),
      ],
      [
        tr('Призначте рейс', 'Dispatch a trip'),
        tr(
          'Оберіть авто біля карти. Порівняйте варіанти за прибутком і пробігом. Натисніть «Відправити» або призначте один сумісний вантаж з біржі. Кнопка додавання замовлення також приймає вільний текст.',
          'Select a vehicle by the map. Compare profit and distance, then dispatch a route or assign a compatible order from the exchange. Create an order also accepts free text.',
        ),
      ],
      [
        tr('Стежте за виконанням', 'Follow delivery'),
        tr(
          'Натисніть дорогу для деталізації вартості або водія для перегляду рейсу. Стежте за затримками, потоком замовлень та надходженнями після кожної доставки.',
          'Select a road for its costs or a driver for their trip. Monitor delays, incoming jobs and the receipts posted when each delivery finishes.',
        ),
      ],
    ],
    driver: [
      [
        tr('Виберіть профіль і авто', 'Choose a profile and vehicle'),
        tr(
          'Виберіть своє ім’я у списку або відкрийте «Реєстрація». Додайте власне авто чи виберіть незакріплене через «Змінити авто». Для прикладу оберіть Наталію Бондар.',
          'Choose your name or open Registration. Register your vehicle or claim an unassigned one under Change vehicle. Select Nataliia Bondar to try the demo shuttle.',
        ),
      ],
      [
        tr('Прийміть рейс', 'Accept a trip'),
        tr(
          'У пропозиціях перегляньте пункти, очікуваний прибуток та тривалість. Натисніть «На карті», а потім «Прийняти рейс».',
          'Review the stops, expected profit and duration in Offers. Choose View on map, then Accept trip.',
        ),
      ],
      [
        tr('Працюйте в дорозі', 'During the trip'),
        tr(
          'Додавайте рекомендовані попутні зупинки. Кнопка «Затримка» дозволяє повідомити про затор, ремонт чи дощ. Надходження за завершені доставки доступні внизу сторінки.',
          'Add recommended along-route stops. Use Report delay for a jam, roadworks or rain. Receipts for completed deliveries appear under Equipment and trip conditions.',
        ),
      ],
    ],
    client: [
      [
        tr('Виберіть доставку', 'Choose a delivery'),
        tr(
          'Виберіть приклад або два пункти у формі чи на карті. Укажіть тип перевезення, вантаж або кількість пасажирів, валюту та строки.',
          'Choose an example or select two stops in the form or on the map. Enter the transport type, load or passenger count, currency and time windows.',
        ),
      ],
      [
        tr('Замовте потрібне оснащення', 'Request equipment'),
        tr(
          'Для вантажу позначте гідроборт чи роклу. Для гідроборта вкажіть вагу найважчого окремого місця. Заявку отримають сумісні автомобілі.',
          'For freight, request a tail lift or pallet truck. Enter the weight of the heaviest individual item for the tail lift. Matching vehicles must support it.',
        ),
      ],
      [
        tr('Підтвердьте й відстежуйте', 'Confirm and track'),
        tr(
          'Розрахуйте вартість та підтвердьте замовлення. У розділі «Мої замовлення» в цьому браузері з’являться номер, призначений водій, час до доставки й демонстраційний платіж.',
          'Get a quote, then confirm. My bookings in this browser shows the reference, assigned driver, time to delivery and simulated payment.',
        ),
      ],
    ],
  };
  dialog(
    tr('Як користуватися', 'How to use this workspace'),
    '<ol class="guide-steps">' +
      content[role]
        .map(([title, body]) => '<li><h3>' + title + '</h3><p>' + body + '</p></li>')
        .join('') +
      '</ol>',
  );
}
