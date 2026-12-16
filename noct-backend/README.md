# NOCT API

Бэкенд магазина NFT-подарков и приёма заявок на коллекционные юзернеймы. Требуется Node.js 24 или новее. Сервер использует встроенный SQLite.

```powershell
cd noct-backend
npm ci
npm start
```

Витрина и API открываются по одному адресу `http://127.0.0.1:3000/`. HTML берётся из файла `../NOCT.html`. Переменная `PORT` задаёт порт, `DATABASE_PATH` задаёт путь к базе. По умолчанию заявки хранятся в `data/noct.sqlite`.

| Метод и путь | Что возвращает |
|---|---|
| `GET /health` | Статус API |
| `GET /api/v1/gifts` | Коллекционные образцы и ссылки на оригинальные изображения. Поддерживает `q` и `category` |
| `GET /api/v1/gifts/{slug}` | Карточку подарка |
| `GET /api/v1/listings` | Лоты из первой страницы Fragment «For sale» с исходной ценой и пересчётом в копейки |
| `POST /api/v1/orders` | Создаёт локальный заказ с фиксированной суммой после проверки карточки Fragment |
| `GET /api/v1/rates/ton-rub` | Справочный курс с тремя знаками после запятой, время и источники |
| `POST /api/v1/username-requests` | Сохранённую заявку по двум полям, `username` и `telegramContact` |

Пара `GRAM/USDT` берётся с Bybit и OKX, а для пересчёта USDT в рубли используется CoinGecko. Кэш действует две минуты. При сбое API может вернуть последний курс с флагом `stale` в течение 15 минут. Если подходящего курса нет, API возвращает `503`.

```powershell
Invoke-RestMethod 'http://127.0.0.1:3000/api/v1/gifts?q=pepe'
Invoke-RestMethod 'http://127.0.0.1:3000/api/v1/username-requests' -Method Post `
  -ContentType 'application/json' -Body '{"username":"example_name","telegramContact":"example_contact"}'
```

Живые лоты доступны по адресу `http://127.0.0.1:3000/api/v1/listings`. Источник — публичная HTML-страница Fragment с сортировкой по возрастанию цены. Сервер обновляет выборку по запросу и кэширует её на 30 секунд. Ответ содержит время наблюдения лота `observedAt` и время обновления курса `rate.updatedAt`. Сумма `estimatedPriceRubKopecks` — пересчёт цены площадки без комиссий и наценки. При недоступности источника или свежего курса маршрут возвращает `503`.

## Вход покупателя и бот NOCT

1. Создайте бота магазина в [BotFather](https://t.me/BotFather). В настройках **Login Widget** добавьте HTTPS-адрес витрины и адрес возврата `https://mrvelora.xyz/api/v1/auth/telegram/callback`. Оставьте алгоритм подписи `RS256`. Скопируйте Client ID и Client Secret из настроек входа. [Telegram Login](https://core.telegram.org/bots/telegram-login)
2. В `noct-backend/.env` укажите `NOCT_PUBLIC_ORIGIN=https://mrvelora.xyz`, `TELEGRAM_LOGIN_CLIENT_ID` и `TELEGRAM_LOGIN_CLIENT_SECRET`. Для бота добавьте `TELEGRAM_BOT_WEBHOOK_SECRET` (например, значение из `openssl rand -hex 32`) и `TELEGRAM_BOT_TOKEN` того же бота. Перезапустите бэкенд.
3. Из папки `noct-backend` запустите `npm run telegram:bot:setup`. Команда устанавливает webhook на `/api/v1/webhooks/telegram-bot` и регистрирует `/start`, `/account` и `/help` в личных чатах. Внешний HTTPS-адрес должен быть доступен Telegram. Внутренний порт NOCT задаётся отдельно. [Telegram Bot API](https://core.telegram.org/bots/api#setwebhook)
4. Откройте личный чат с ботом и отправьте `/start`. Перейдите в кабинет, войдите через Telegram, выйдите и войдите повторно.

Витрина вызывает `GET /api/v1/account`. В этом ответе отображается только профиль текущего сеанса. Вход привязывает кабинет к подтверждённому Telegram ID, поэтому смена `@username` обновляет профиль в том же аккаунте. Учётные записи и сеансы хранятся в SQLite. У пользователя магазина и у серверного аккаунта, который читает маркет, независимые авторизации.

## Заказ на подарок

```powershell
$item = (Invoke-RestMethod 'http://127.0.0.1:3000/api/v1/listings').items[0]
$key = [guid]::NewGuid().ToString()
$order = @{
  listingId = $item.id
  expectedPriceNanoTon = $item.priceNanoTon
  expectedAmountRubKopecks = $item.estimatedPriceRubKopecks
  recipient = 'example_contact'
} | ConvertTo-Json
$created = Invoke-RestMethod 'http://127.0.0.1:3000/api/v1/orders' -Method Post `
  -Headers @{ 'Idempotency-Key' = $key } -ContentType 'application/json' -Body $order
```

Для создания заказа API загружает карточку лота напрямую с Fragment и сверяет цену из каталога в TON и рублях. При изменении цены возвращается `409 price_changed` с новой суммой. Клиенту нужно показать эту сумму покупателю и отправить подтверждённую заявку с новым ключом. Снятый с продажи подарок возвращает `409 listing_unavailable`.

Запись со статусом `quoted` фиксирует сумму до пяти минут, максимум до завершения продажи по данным Fragment. При повторе запроса с тем же ключом и полями API возвращает прежний заказ. По истечении срока повтор вернёт статус `expired`. Запись хранится в SQLite. Фиксация суммы действует внутри NOCT. Бронирование на площадке, списание и выдача потребуют подключения оплачиваемого заказа.

Повторная заявка от того же контакта на то же имя возвращает существующую запись. Контакт хранится в локальной базе.

## Сквозной режим для фронтенда

В Bash из папки `noct-backend`:

```bash
NOCT_CHECKOUT_DEMO=1 npm start
```

В PowerShell из той же папки:

```powershell
$env:NOCT_CHECKOUT_DEMO = '1'
npm start
```

Откройте `http://127.0.0.1:3000/` и оформите заказ прямо на витрине. Этот режим использует отдельную базу `data/noct-demo.sqlite`, один демонстрационный лот и фиксированный курс. Для примеров подойдёт любой положительный числовой Telegram ID. Сами демоплатежи живут в памяти процесса. Тест начатого демоплатежа после перезапуска следует проводить на новом заказе.

| Метод и путь | Действие |
|---|---|
| `GET /api/v1/checkout/listings` | Получить доступные для оформления лоты, цену в нанотонах и сумму в копейках |
| `POST /api/v1/orders` | Передать `listingId`, `recipientTelegramId`, `expectedPriceNanoTon`, `expectedAmountRubKopecks` и заголовок `Idempotency-Key` |
| `POST /api/v1/orders/{id}/payment` | Передать JSON `{}` и получить `payment.confirmationUrl` в боевом режиме или `payment.id` в деморежиме |
| `POST /api/v1/demo/confirm` | Отправить `{"paymentId":"…"}` из деморежима |
| `GET /api/v1/orders/{id}` | Получить статус. В деморежиме переход в `delivered` занимает несколько секунд |

В URL возврата сервер добавляет `orderId`. Фронтенд опрашивает `GET /api/v1/orders/{id}`. Служебные статусы закупки и отправки можно отображать как «Готовим подарок». `delivering` означает, что площадка приняла заявку на вывод. `delivered` выставляется после подтверждения площадки. `needs_review` означает ручную сверку, `refunded` — подтверждённый возврат.

Идентификаторы заказов сгенерированы случайно и служат ссылками доступа к статусу. API публичного статуса не возвращает Telegram ID получателя. Административные маршруты требуют заголовок `Authorization: Bearer <NOCT_ADMIN_TOKEN>`.

## Встроенный маркет Telegram

Каталог читает официальный вторичный рынок Telegram через MTProto. Создайте приложение для своего аккаунта в [my.telegram.org](https://my.telegram.org/apps), чтобы получить `api_id` и `api_hash`. Для этого режима нужен пользовательский сеанс. Токен бота для чтения перепродаж не подходит. [Метод Telegram](https://core.telegram.org/method/payments.getResaleStarGifts)

Из корня репозитория в Bash:

```bash
cd noct-backend
npm ci
if [ ! -e .env ]; then (umask 077; cp .env.example .env); fi
nano .env
```

Заполните в `noct-backend/.env` поля `TELEGRAM_API_ID` и `TELEGRAM_API_HASH`. Шаблон уже содержит `NOCT_CATALOG_SOURCE=telegram` и внутренний порт `3000`. Затем из той же папки:

```bash
npm run telegram:login
npm start
```

Обе команды читают `.env` из папки `noct-backend`. Переменные, уже заданные в оболочке или настройках службы, имеют приоритет. Если запускаете через systemd, укажите папку `noct-backend` в `WorkingDirectory` и используйте `npm start` либо передайте Node параметр `--env-file-if-exists=.env`.

Авторизуйте отдельный аккаунт магазина. Для входа введите номер, код и, если Telegram запросит, пароль двухэтапной проверки в своём терминале. Сеанс хранится в `data/telegram.session`. Для службы используйте постоянный путь через `TELEGRAM_SESSION_FILE` и запускайте инициализацию под тем же пользователем. Храните хеш и файл сеанса вне Git. Уберите `NOCT_CHECKOUT_DEMO` и `NOCT_TEST_PAYMENTS` из окружения службы.

`GET /api/v1/checkout/listings` вернёт `source: "Telegram"` и страницу до 24 лотов. Сервер в фоне обходит коллекции и страницы встроенного маркета, сохраняет в SQLite лоты с положительной ценой в TON, включая лоты с выбором оплаты в TON или Stars, и выдерживает лимиты Telegram. Витрина читает данные из базы, в том числе после перезапуска. Параметр `cursor` принимает `nextCursor` из предыдущего ответа. Поиск `q` и сортировка `sort` применяются ко всей проиндексированной витрине. Когда витрина догнала первичную синхронизацию, `waiting: true` сообщает, что можно повторить запрос с последним курсором. `observedAt` показывает время последней успешной синхронизации, а `stale: true` сигнализирует о задержке или ошибке обновления. Изображения загружаются с CDN Fragment.

Для приёма рублей заполните `ANORE_*` и `NOCT_ADMIN_TOKEN` по примеру `.env.example`. Укажите публичный HTTPS-адрес витрины в `ANORE_RETURN_URL` и публичный HTTPS-адрес маршрута `/api/v1/webhooks/anore` в `ANORE_CALLBACK_URL`. Для закупок нужен баланс в Telegram-аккаунте магазина. После проверки реквизитов и платёжного сценария задайте `NOCT_TELEGRAM_CHECKOUT=1`. При выключенном оформлении API продолжает отдавать лоты в режиме `catalog`.

Покупатель вводит публичный `@username` получателя. Сервер привязывает заказ к найденному Telegram ID и сверяет получателя и цену перед созданием платежа и после подтверждения Anore. Покупка на маркете оформляется сразу на получателя. Если лот исчез или цена изменилась после оплаты, заказ попадает на сверку. При неизвестном результате выдачи заказ также попадает на сверку. Возврат через Anore проводится из кабинета провайдера.

## Живой каталог Portals без оплаты

Создайте ключ только для чтения в Portals, в разделе **Partner API** профиля. Запускайте этот режим с `PORTALS_API_KEY`, без `ANORE_*` и переменных деморежима. В Bash из папки `noct-backend`:

```bash
read -rsp 'Portals API key: ' PORTALS_API_KEY
printf '\n'
export PORTALS_API_KEY
npm start
```

Для сервиса под systemd задайте ключ в закрытом файле `EnvironmentFile` существующего сервиса и перезапустите его. Проверьте `GET /api/v1/checkout/listings`: успешный ответ содержит `source: "Portals"`, `mode: "catalog"` и лоты с `priceTon` и `amountRubKopecks`. В этом режиме цены видны, оформление покупки отключено. Каталог кэширует первую страницу на 30 секунд. Поле `observedAt` показывает время загрузки этой страницы.

Ключу на чтение нужен доступ к Partners API. Если Portals возвращает ошибку, проверьте настройки доступа и тариф в кабинете. [Partners API Portals](https://docs.portals.tg/developers/api/)

## Подключение платёжного провайдера и Portals

Боевой режим выбирается наличием настроек провайдеров. Переменные окружения задаются на сервере. Секреты хранятся вне фронтенда.

| Переменная | Назначение |
|---|---|
| `ANORE_SHOP_ID`, `ANORE_API_KEY` | Числовой ID кассы и API-ключ Anore |
| `ANORE_WEBHOOK_SECRET` | Секрет проверки входящих уведомлений |
| `ANORE_REQUEST_SECRET` | Секрет подписи исходящих запросов, если касса требует подпись |
| `ANORE_RETURN_URL` | HTTPS-адрес витрины для возврата после оплаты |
| `ANORE_CALLBACK_URL` | Публичный HTTPS-адрес обработчика `/api/v1/webhooks/anore` |
| `PORTALS_API_KEY` | Токен Partners API с правами покупки и вывода |
| `NOCT_ADMIN_TOKEN` | Случайный секрет для администрирования, минимум 24 символа |
| `NOCT_FRONTEND_ORIGIN` | Разрешённый origin фронтенда для раздельного размещения |
| `NOCT_MARKUP_BPS`, `NOCT_DELIVERY_FEE_KOPECKS` | Наценка в базисных пунктах и фиксированная доплата в копейках. Начальные значения равны нулю |
| `DATABASE_PATH` | Постоянный путь к SQLite-базе |

Процесс слушает только loopback. Публичный HTTPS-прокси должен передавать уведомления на `POST /api/v1/webhooks/anore`. Сервер проверяет HMAC-SHA256 исходных байтов тела с заголовком `Anore-Signature`, затем запрашивает платёж назад у Anore и сверяет заказ, сумму, валюту и статус. Тестовые платежи Anore отправляются на сверку. Известные платежи опрашиваются при потере уведомления. Если создание счёта завершилось неопределённо, второй POST автоматически не отправляется. Для развёртывания используйте один процесс с постоянной базой.

Автоматический заказ оформляется по данным `/checkout/listings`. Перед оплатой сервер сверяет цену и проверяет, зарегистрирован ли получатель в Portals. Выдача поддерживает подарки Portals без ончейн-адреса и без действующей блокировки передачи. Таймаут закупки или отправки переводит заказ на сверку. Повторные запросы на списание и неизвестные операции Portals обрабатываются отдельно. Закупка и отправка с неизвестным результатом автоматически не повторяются.

Список заявок на юзернеймы доступен через `GET /api/v1/admin/username-requests`. Сверка заказов доступна через `GET /api/v1/admin/reviews` и `GET /api/v1/admin/orders/{id}`. Возврат по платежу Anore проводится вручную: в проверенном публичном контракте SDK операции возврата нет.

Боевые операции требуют разрешённой категории магазина, настроенного бизнес-сценария платежей и чеков, учётных данных Anore, доступа Portals и баланса для закупок и комиссий. Интеграции реализованы по документации. Для боевого запуска нужно испытать их с учётными данными магазина.

- [Публичный SDK Anore](https://pkg.go.dev/github.com/anore-payments/sdk-go)
- [Portals. Покупка подарка](https://docs.portals.tg/developers/api/post-nfts)
- [Portals. Вывод в Telegram](https://docs.portals.tg/developers/api/post-nfts-withdraw)

## Отдельная симуляция оплаты для Fragment

В Bash из папки `noct-backend`:

```bash
NOCT_TEST_PAYMENTS=1 npm start
```

В PowerShell из той же папки:

```powershell
$env:NOCT_TEST_PAYMENTS = '1'
npm start
```

Этот режим использует отдельную SQLite-базу `data/noct-simulation.sqlite`. Создайте заказ по примеру выше на том же сервере и сохраните ответ в `$created`. Затем выполните два HTTP-запроса.

```powershell
$base = 'http://127.0.0.1:3000/api/v1'
$pending = Invoke-RestMethod "$base/test/orders/$($created.id)/payment" -Method Post `
  -ContentType 'application/json' -Body '{}'
$event = @{
  amountRubKopecks = $pending.amountRubKopecks
  currency = $pending.currency
} | ConvertTo-Json
Invoke-RestMethod "$base/test/payments/$($pending.payment.id)/confirm" -Method Post `
  -ContentType 'application/json' -Body $event
Invoke-RestMethod "$base/orders/$($created.id)"
```

`paid` означает успешное подтверждение в симуляторе. При поздней оплате, изменении цены, снятии лота с продажи или ошибке Fragment заказ переходит в `needs_review` с причиной в `payment.reviewReason`. Повторное подтверждение возвращает уже записанный результат. Закупка и выдача потребуют отдельной интеграции.

Запуск проверок — `npm test`.

Для будущей автоматизации у Portals есть [Partners API](https://docs.portals.tg/developers/api/) с операциями покупки и вывода подарков в Telegram. Для проверки вывода нужен доступ на запись и числовой Telegram ID получателя. Текущий каталог использует Fragment. Чтобы использовать Portals для закупки, сначала потребуется получать предложения Portals и хранить их идентификаторы.
