export function showGuide(role, tr, dialog, presentation) {
  const content = {
    operator: [
      [
        tr('Підготуйте автопарк', 'Set up the fleet'),
        tr(
          'У блоці «Автопарк» відкрийте реєстрацію. Через «Запросити водія» надайте водієві код саме для його профілю. Додайте водія та авто разом або окремо. Укажіть базу, вантажність, місця й оснащення. Для гідроборта введіть його вантажність у кілограмах.',
          'Open Registration in Fleet. Use Invite driver to issue a code for a specific profile. Add a driver and vehicle together or separately. Enter the base, payload, seats and equipment. For a tail lift, enter its rated capacity in kilograms.',
        ),
      ],
      [
        tr('Призначте рейс', 'Dispatch a trip'),
        tr(
          'На біржі знайдіть замовлення за номером CF- і натисніть «Призначити авто». Оберіть сумісне авто та підтвердьте. Фільтр «Міжнародні» показує транскордонні замовлення. Біля карти можна порівняти прибуток і пробіг рекомендованих рейсів.',
          'In the order exchange, find the CF- reference and select Assign vehicle. Choose a compatible vehicle and confirm. Use International to find cross-border orders. By the map, compare profit and distance for recommended trips.',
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
        tr('Увійдіть та підготуйте авто', 'Sign in and choose a vehicle'),
        tr(
          'Створіть акаунт водія. Якщо диспетчер уже завів ваш профіль, введіть його одноразовий код під час реєстрації. Інакше додайте своє авто або оберіть незакріплене через «Змінити авто».',
          'Create a driver account. Enter the operator’s one-time invitation during registration to link an existing driver and vehicle. For a new profile, register your vehicle or choose an unassigned one under Change vehicle.',
        ),
      ],
      [
        tr('Знайдіть замовлення', 'Find an order'),
        tr(
          'На біржі є заявки клієнтів і диспетчерів. Знайдіть номер або виберіть «Можу прийняти». Сірі картки пояснюють, чому вантаж, строки, джерело чи поточний рейс не дозволяють прийняти заявку. Після прийняття її побачать у рейсі всі три кабінети.',
          'The order board includes client and operator submissions. Search by reference or choose I can take. Grey cards explain equipment, timing, source and current-trip constraints. Accepting a job updates its status across all three workspaces.',
        ),
      ],
      [
        tr('Порівняйте чистий прибуток', 'Compare net profit'),
        tr(
          'Для вільного авто ми віднімаємо пальне, знос, час, дорожні й прикордонні збори та обробку від доходу всього рейсу з поверненням на базу. Найприбутковіші рейси йдуть першими. За рівного прибутку перевагу мають менший порожній пробіг і коротший час.',
          'For an idle vehicle we subtract fuel, wear, driver time, tolls, border fees and handling from the revenue of the entire round trip. Highest net profit comes first. Ties favour less empty travel, then shorter time.',
        ),
      ],
      [
        tr('Підберіть оплачуване повернення', 'Find a paying return load'),
        tr(
          'Ми порівнюємо той самий рейс із наступним замовленням у напрямку бази та без нього. Позначка «Оплачуване повернення» показує приріст прибутку й зекономлені порожні кілометри з урахуванням під’їзду до завантаження. Натисніть «На карті», а потім «Прийняти рейс», щоб забронювати всі його замовлення разом.',
          'We compare the same trip with and without a further load towards base. Paid return shows the extra net profit and the empty kilometres saved, including travel to its pickup. Use View on map, then Accept trip to reserve the displayed orders together.',
        ),
      ],
      [
        tr('Стежте за дорогою', 'Follow the trip'),
        tr(
          'Під час рейсу пропозиції відсортовано за додатковим прибутком. Вони зберігають пройдений шлях і строки та обмежують об’їзд. Натисніть машину для швидкості та часу, дорогу для відстані чи напрямку. Через «Затримка» повідомте про затор, ремонт чи дощ.',
          'During a trip offers rank by additional profit and preserve the travelled path and deadlines within the detour limit. Select the vehicle for speed and time, or the road for distance and direction. Use Report delay for a jam, roadworks or rain.',
        ),
      ],
    ],
    client: [
      [
        tr('Виберіть доставку', 'Choose a delivery'),
        tr(
          'Увійдіть або створіть акаунт клієнта. Виберіть приклад або два пункти у формі чи на карті. Укажіть тип перевезення, вантаж або кількість пасажирів, валюту та строки.',
          'Sign in or create a client account. Choose an example or select two stops in the form or on the map. Enter the transport type, load or passenger count, currency and time windows.',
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
          'Розрахуйте вартість та підтвердьте замовлення. У розділі «Мої замовлення» з’являться номер, призначений водій, час до доставки й демонстраційний платіж.',
          'Get a quote, then confirm. My bookings shows the reference, assigned driver, time to delivery and simulated payment.',
        ),
      ],
    ],
  };
  if (presentation) {
    content.operator[0] = [
      tr('Додайте замовлення', 'Create an order'),
      tr('Відкрийте форму замовлення або вставте повідомлення. Після підтвердження заявку побачить водій на біржі.', 'Fill in the order form or paste a message. The confirmed order appears on the driver’s board.'),
    ];
    content.driver[0] = [
      tr('Огляньте авто', 'Check your vehicle'),
      tr('Ви у зміні Наталії Бондар. Виберіть сумісне замовлення на біржі та прийміть його в рейс.', 'You are viewing Nataliia Bondar’s demo shift. Choose a compatible order on the board and accept it.'),
    ];
    content.client[0] = [
      tr('Виберіть доставку', 'Choose a delivery'),
      tr('Виберіть приклад або вкажіть пункти відправлення й доставки. Підтверджені замовлення зберігаються для цього браузера.', 'Choose an example or select a pickup and destination. You can track confirmed bookings from this browser.'),
    ];
  }
  dialog(
    tr('Як користуватися', 'How to use this workspace'),
    '<ol class="guide-steps">' +
      content[role]
        .map(([title, body]) => '<li><h3>' + title + '</h3><p>' + body + '</p></li>')
        .join('') +
      '</ol>',
  );
}
