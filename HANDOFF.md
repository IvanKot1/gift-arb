# Промт для переноса в новый чат

Скопируй всё, что ниже разделителя, в новый чат.

---

## Контекст проекта

Windows 11, PowerShell. Папка проекта: `G:\gift-arb` (перенесена с C 08.12.2026).

Задача: связать два готовых open-source бота в одну автоматизированную систему, чтобы
арбитражник (Python) передавал сигнал снайперу (Node.js) на автоматическую покупку
Telegram-подарков. Без Docker, всё на localhost.

- Радар: `github.com/Elchin-bit/nft-arbitrage-bot` (Python, aiogram, aportalsmp). Сканирует **только Portals**, присылает уведомления в Telegram при ROI > 20%.
- Снайпер: `github.com/alexopsec/telegram-gift-sniper` (Node.js, TUI).

## Проверенные факты про исходники (не перепроверять, это читалось в коде)

1. В снайпере **НЕТ функции покупки**. `utils/marketManager.js → startMarketMonitoring()` —
   заглушка: спрашивает маркет и подарок, печатает строку и выходит. В `utils/` всего три
   файла: `index.js`, `marketManager.js`, `telegramClient.js`. В `index.js` (~стр. 349) есть
   опечатка `await delay(200); z` → ReferenceError при выходе из меню.
2. Покупающий слой написан заново: `POST https://portal-market.com/api/nfts`,
   заголовок `Authorization: <PORTALS_AUTH_TOKEN>`, тело
   `{"nft_details":[{"id":"<uuid>","price":"1.85"}]}`. Спецификация взята из библиотеки
   `aportalsmp` (функция `gifts.buy`), а не выдумана. `aportalsmp` есть на PyPI (1.3),
   хотя README репозитория утверждает обратное.
3. `Gift.attributes` в арбитражнике — **список** словарей `[{'type':'model','value':...}]`,
   а не плоский dict. `Gift` поля: `id, name, number, price, collection_id, photo_url,
   attributes, platform, url, timestamp`.
4. `ProfitAnalysis` поля: `gift_id, profit_percent, profit_ton, risk_score, confidence,
   strategy, reasoning, target_price`. Шкалы **0..1** для `confidence` и `risk_score`
   (`risk_score = 1.0 - confidence`), несмотря на докстринг «0-100». `confidence` всегда
   равен 0.8 или 0.85.
5. Баги самого репозитория арбитражника (задокументированы, код не правился):
   `MIN_PROFIT_PERCENT` игнорируется (в `analyzers/profit_analyzer.py` жёстко
   `MIN_PROFIT_THRESHOLD = 20`); `MAX_RISK_SCORE` нигде не проверяется;
   `config.MAX_PRICE_TON = 40` спорит с `MAX_PRICE_PER_TX = 5` в снайпере.
6. В `requirements.txt` арбитражника не было `rlottie-python` (импорт в
   `analyzers/profit_analyzer.py`) — добавлено и установлено.

## Что уже сделано и лежит в папке

```
gift-arb\
├── .env / .env.example        общий секрет, лимиты, токены
├── .gitignore                 .env, state.json, data/, logs/, markets/mrkt.json
├── README.md                  архитектура, контракт сигнала, защита
├── INSTALL.md                 15 шагов установки с нуля
├── REMOTE.md                  доступ к панели с телефона (Tailscale / туннель)
├── MRKT.md                    MRKT: подтверждённый API, токен, настройка радара
├── start-all.bat / .ps1       поднять API + радар в двух окнах (chcp 65001, CRLF)
├── start-panel.bat            поднять только панель, ботов запускать кнопками
├── stop-all.bat               погасить (по порту 8787)
├── docs\                      скриншоты панели (light/dark/paused/empty)
├── sniper\                    Node.js, «руки»
│   ├── api-server.js          Express на 127.0.0.1:8787 + веб-панель
│   ├── executor.js            покупка: Portals (жёстко) + адаптер по шаблону (mrkt)
│   ├── guard.js               лимиты, бюджет, кулдаун, dedupe, пауза (state.json)
│   ├── stats.js               события в data/events-ДАТА.jsonl + агрегаты
│   ├── auth.js                вход в панель: HMAC-cookie, лимит попыток
│   ├── bots.js                супервизор: запуск/стоп/рестарт радара из панели
│   ├── dashboard.html         SPA без CDN: KPI, журнал, график, стоп-кран, боты
│   ├── markets\mrkt.json      шаблон запроса покупки (enabled:false по умолчанию)
│   ├── tools\from-curl.js     cURL из DevTools → шаблон markets/<market>.json
│   ├── tools\buy-now.js       ручной сигнал из консоли (--market --nft-id --price)
│   ├── test-signal.js         тестовый сигнал (--market mrkt)
│   └── test-security.js       10 проверок защиты и валидации
└── arbitrage\                 Python, «глаза»
    ├── signal_bridge.py       мост: HMAC-подпись, ретраи, сборка сигнала
    ├── test_bridge.py         самопроверка моста (поля + отправка)
    ├── PATCH_main_py.md       4 правки в main.py/config.py
    ├── config.py              создан из config.example.py, токены-заглушки
    ├── mrkt_client.py         клиент api.tgmrkt.io (saling / buy / balance)
    ├── mrkt_scanner.py        радар MRKT: андеркат внутри коллекции
    ├── mrkt_get_token.py      токен MRKT через MTProto (когда Mini App даёт 403)
    └── run.bat
```

## Как это работает

Арбитражник нашёл лот → `signal_bridge.send_opportunity()` собирает payload → `POST
http://127.0.0.1:8787/buy` с `x-api-token` и `x-signature` (HMAC-SHA256 от
`"<timestamp>.<raw body>"`, окно 120 c) → снайпер проверяет токен, подпись, валидацию,
предохранители → `executor` покупает → событие пишется в `stats` → видно в панели.

Защита: bind на 127.0.0.1; timingSafeEqual для токена; HMAC + timestamp против replay;
лимиты (цена за лот, дневной бюджет, покупок в час, пауза между покупками, dedupe по
`nft_id`); панель — пароль из `DASHBOARD_PASSWORD`, cookie `<exp>.<hmac>` httpOnly +
SameSite=Strict, 5 попыток входа / 5 мин, `x-csrf: 1` на изменяющих запросах.

## Важное ограничение по маркетам

Радар сканирует **только Portals**. MRKT подключён как **место покупки** через адаптер
`markets/mrkt.json` (шаблон запроса, `{{nft_id}}`, `{{price}}`, `{{token}}`,
`price_multiplier`), потому что публичной документации на API MRKT нет — эндпоинт
захватывается в DevTools и конвертируется через `tools/from-curl.js`. Автоснайпа на
MRKT нет: лотов оттуда радар не видит, пока не написан второй монитор.

## Состояние на момент передачи

- `DRY_RUN=true`, `DASHBOARD_PASSWORD` задан, `BRIDGE_SECRET` сгенерирован (64 hex).
- `PORTALS_AUTH_TOKEN` в `.env` **пустой**, в `config.py` три заглушки `YOUR_..._HERE`
  (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `PORTALS_AUTH_TOKEN`), `MAX_PRICE_TON = 40`.
- Python-зависимости установлены (aiogram, numpy, pandas, scikit-learn, Pillow,
  colormath, colorspacious, rlottie-python, aportalsmp 1.3).
- Сервер запускается через `start-all.bat`; окно `SNIPER-API` закрывать нельзя.

## Проверено тестами (всё на DRY_RUN)

`node test-security.js` — 10/10 PASS (чужой токен, битая подпись, replay, низкий ROI,
цель ниже цены, дорогой лот, нет confidence, нет risk_score, цена выше max_price_ton,
повторный лот). `python test_bridge.py` — поля сигнала верные, ответ `200 dry_run`.
`node test-signal.js --market mrkt` — 200 после включения шаблона.
**Не проверено: реальная покупка за TON** — нет токена и баланса.

## Исправленные баги (при ревью логики)

1. `model`/`backdrop` всегда пустые: attributes читались как dict вместо списка.
2. `AUTO_BUY_ENABLED` читался только из env, хотя инструкция велит писать в `config.py` →
   автопокупка молча выключена. Теперь приоритет у `config.py`.
3. Отсутствующие `confidence`/`risk_score` проходили валидацию (`NaN < 0.7 === false`).
4. `max_price_ton` считался, но не проверялся — теперь 422 при превышении.
5. Прогноз профита считался без комиссии 5% — теперь из `profit_ton`.
6. `502 not_configured` ретраился; лог писал «купил» при dry_run.

## Что осталось сделать пользователю

1. Взять `authorization` из DevTools на portal-market.com, вставить в `config.py` (стр. 101)
   и в `.env`.
2. `TELEGRAM_BOT_TOKEN` (@BotFather) и `TELEGRAM_CHAT_ID` (@userinfobot) в `config.py`.
3. `MAX_PRICE_TON = 5` в `config.py`.
4. `stop-all.bat` → `start-all.bat` (сервер должен подхватить правки).
5. 2–3 дня наблюдать в DRY_RUN, потом `DRY_RUN=false`.

## Управление ботами и доступ с телефона (добавлено 08.12)

- `sniper/bots.js` — супервизор дочерних процессов. Список `DEFS` (сейчас: радар;
  снайпер помечен `self` и не гасится из своей панели). Запуск через `spawn`,
  `python` с фолбэком на `py -3`, вывод обоих потоков пишется в `logs/bots/<id>.log`
  и в кольцевой буфер на 120 строк. Остановка — `taskkill /PID /T /F` (иначе python
  остаётся жить). Произвольную команду через API выполнить нельзя.
- Новые эндпоинты: `GET /api/bots`, `POST /api/bots/action {id, action}` (нужны сессия
  и заголовок `x-csrf: 1`). Статус ботов приходит и в `/api/overview` полем `bots`.
- Панель: карточка «Боты» с кнопками Запустить / Перезапуск / Стоп, «Запустить всех»,
  раскрывающийся лог. Мобильная вёрстка (кнопки 44px, скрытые колонки таблицы),
  PWA: `/manifest.json`, `/icon.svg`.
- `SNIPER_HOST` в `.env` (по умолчанию `127.0.0.1`). Валидируется как IPv4,
  `0.0.0.0` запрещён жёстко. Для телефона — IP из Tailscale (`100.x.y.z`).
- При выходе сервера гасятся только боты, поднятые панелью; радар из `start-all.bat`
  не трогается.

## MRKT (добавлено 08.12)

Источники проверены по коду: `boostNT/MRKT-API` (документация), `mrkts 0.2.3` и
`tgmrkts 0.1.0` на PyPI (рабочие клиенты). Репозиторий
`smashguidetram/telegram-gifts-mrkt-sniper-bot` — 404, код оттуда не брали.
`kloveren/morgan-gift-plugins` покупает на MRKT только через агрегатор цен,
но подтверждает комиссию площадки 8%.

Подтверждённое API, база `https://api.tgmrkt.io/api/v1`:
- `POST auth {"data": tgWebAppData}` → `token`;
- `POST gifts/saling` → `{"gifts": [...], "cursor": ...}`, `count <= 20`, цена в
  нанотонах (1 TON = 1e9), заголовки `authorization: Bearer <token>` + cookie
  `access_token=<token>` + `origin/referer: cdn.tgmrkt.io`;
- `POST gifts/buy {"ids": ["<id>"]}` — цена НЕ передаётся, списывается текущая;
- `GET balance`, `GET gifts/collections`.

Сделано:
- `arbitrage/mrkt_client.py` — aiohttp-клиент, ретраи 429/5xx, разбор цены из
  нескольких возможных полей, прокси `MRKT_PROXY`.
- `arbitrage/mrkt_scanner.py` — отдельный радар. Стратегия «андеркат»: самый
  дешёвый лот против следующего ценового уровня той же коллекции; порог
  `MRKT_MIN_DISCOUNT_PERCENT`, комиссия `MRKT_FEE_PERCENT`. Шлёт сигнал
  `market: "mrkt"` через `signal_bridge`.
- `sniper/executor.js` — нативная покупка `buyMrkt`, до покупки сверяет цену
  через `gifts/saling` (`MRKT_PRICE_CHECK=warn|strict|off`). При `price_changed`
  API возвращает 409, чтобы мост не ретраил. `markets/mrkt.json` больше не
  используется (файл оставлен, marketplace status показывает MRKT как native).
- `sniper/bots.js` — третий бот «Радар MRKT» в панели.
- `.env`/`.env.example` — 11 новых ключей `MRKT_*`, `MRKT.md` с инструкцией.

Важный нюанс контракта: `profit_percent` в сигнале — ВАЛОВЫЙ разрыв (иначе порог
`MIN_PROFIT_PERCENT=20` отклонял бы все сигналы), `profit_ton` — чистая прибыль
после комиссии, `target_price_ton` — валовая следующая цена (должна быть больше
цены входа для валидации `/buy`).

Проверено: синтаксис JS/Python, разбор нанотонов, детекция андерката, сигнал
проходит валидацию снайпера, `node test-signal.js --market mrkt` → 200 dry_run,
запуск «Радар MRKT» из панели → понятная ошибка про пустой токен (код 2).
НЕ проверено: живой API с токеном — без токена `api.tgmrkt.io` отвечает 404
(возможно, нужен прокси из-за географии), реальная покупка не тестировалась.

ИЗ КОДА ФРОНТЕНДА MRKT (скачан cdn.tgmrkt.io, RELEASE_VERSION 54662):
- `POST gifts/buy` шлётся как `{ids:[...], prices:{id: price}}` — старый контракт
  из mrkts/tgmrkts ({ids}) неполный. Исправлено в executor.js и mrkt_client.py.
- цена лота называется `salePrice`, парсер обновлён;
- проверка цены — `POST gifts/saling/by-ids {ids:[...]}`, снайпер переведён на него;
- auth-preflight получает token и дальше ходит с cookie access_token.

На машине пользователя найдены расширения Browsec VPN и Planet VPN. Из локального
хранилища Browsec извлечены LV-прокси (например lv99.rapidstaticserve.cc:443),
выход действительно в Латвии, но MRKT всё равно 404 с пустым телом при любом
профиле curl_cffi → похоже, нужна живая браузерная сессия/cookie, а не только токен.

ВАЖНО (найдено 08.12 после получения токена): MRKT за Cloudflare различает
TLS-отпечаток. В браузере `/auth` = 200, а `aiohttp` с тем же токеном = 404.
`mrkt_client.py` переведён на `curl_cffi.requests.AsyncSession(impersonate="chrome")`
с fallback на aiohttp; `mrkt_get_token.py` тоже использует curl_cffi.
`curl_cffi 0.17.0` установлен в системный Python 3.12 (`C:\Users\User\AppData\Local\Programs\Python\Python312`), потому что в `.bat` используется другой interpreter, чем в окружении ассистента. Перебор профилей chrome131..chrome152/edge/safari дал везде 404 с пустым телом → блок по exit-IP, а не по TLS. В рабочем браузерном ответе `cf-ray:…-AMS` (Амстердам); найден локальный прокси `127.0.0.1:10809` (Clash). Нужно выставить тот же узел/страну и `MRKT_PROXY=http://127.0.0.1:10809`. Пользователь подтвердил: VPN — только
браузерное расширение, страна Латвия; `10809` у него закрыт, поэтому curl
получает connection refused. Добавлены `arbitrage/mrkt_check.py` (печатает
выходной IP, умеет `--proxy`, при недоступном прокси откатывается на прямой
выход) и `check-proxy.bat` (интерактивный ввод адреса прокси). Добавлены
`check-mrkt.bat` — диагностика с машины пользователя (токен/баланс не печатает,
печатает готовую строку MRKT_COLLECTIONS).

Подключили `arbitrage/mrkt_get_token.py` (pyrogram уже стоит): получить токен
через MTProto, если Mini App открывается с `auth / 403 / Forbid 4` и DevTools
недоступен. Новые ключи в .env: `MRKT_API_ID`, `MRKT_API_HASH`, `MRKT_SESSION`.
Проверено: без ключей скрипт выходит с кодом 2 и понятной подсказкой.
Скрипт дополнительно печатает выходной IP (ipwho.is) и ругается на РФ / IP
дата-центра. Пользователь сообщил: Mini App открывает **в браузере** с VPN,
находится в РФ. Точное значение кода `Forbid 4` неизвестно — в MRKT.md дан
порядок проверок (уйти из браузера в Telegram Desktop, прокси в настройках
Telegram, residential вместо дата-центра, перелогин).

## РАЗРЕШЕНИЕ проблемы MRKT (08.12, итог — читать первым)

Всё, что выше про 404 / TLS / VPN / «нужна живая сессия», **устарело и неверно**.
Настоящая причина: в `MRKT_AUTH_TOKEN` лежала строка `access_token=<uuid>` длиной
49 вместо чистого UUID длиной 36. API видел гостевой запрос и отдавал пустой 404,
а `GET /me` — `403 GUEST_CAPTCHA_REQUIRED`.

После очистки токена **всё заработало напрямую, без прокси и без VPN**:
`GET me`, `gifts/collections` (136), `gifts/saling` (141 463 лота),
`gifts/saling/by-ids`, `balance` — все 200. Выходной IP был US (UXHOST LTD),
то есть география не была причиной.

Что исправлено:
- `.env`: токен очищен; `MRKT_PROXY=` пусто; `MRKT_COLLECTIONS=Lunar Snake,Vice Cream,Snake Box,Lol Pop`;
  `MRKT_MAX_PRICE_TON=20` (флор ≈ 6.5 TON, старый лимит 5 отсекал всё);
  `MRKT_FEE_PERCENT=2` (по живому API `salePrice / salePriceWithoutFee = 1.02`,
  старые 8% неверны); `MRKT_MIN_DISCOUNT_PERCENT=3`.
- Добавлены per-market лимиты `MRKT_MIN_PROFIT_PERCENT=3` и `MRKT_MAX_PRICE_PER_TX=10`:
  общий порог 20% и потолок 5 TON от Portals для MRKT неподходящи.
  `api-server.js` выбирает их по `market === 'mrkt'`, `guard.js` — по тому же полю.
  Для Portals поведение не изменилось.
- `mrkt_client.clean_token()` / `mrktHeaders()` / `mrkt_check.py` отрезают
  `access_token=`, `Bearer `, `token=` и предупреждают о них.
- `mrkt_get_token.py` шлёт на `/auth` тело `{data, appId: null}` как живой фронтенд.

Проверено: синтаксис JS/Python, `check-mrkt` (все 200), `test-security.js` 10/10,
`test-signal.js --market mrkt` → 200 dry_run, краткий запуск радара без ошибок.

Важно: текущий стакан — флор ~6.46 TON, 20 ближайших лотов в пределах ~1%.
Стратегия андерката ищет разрыв от 3%, поэтому сигналов сейчас **нет — это
норма**. Реальная покупка не тестировалась, `DRY_RUN=true`.

## Хостинг: проверка Awesome-Web-Hosting репозиториев (08.12)

Проверены `pavel1337/Awesome-Web-Hosting-2026`, `nuhmanpk/Awesome-Web-Hosting`
и официальные страницы кандидатов. Репозитории — только списки, готового VPS
или кода для ботов в них нет.

Итог по кандидатам без иностранной карты:
- **Uppcoder Spark** — лучший вариант для теста: free forever, 1 always-on stack,
  1 CPU, **500 CPU-секунд/день**, 2 GB RAM, 2 GB disk, terminal + SSH из коробки,
  кастомный Node/Python-процесс, свой порт, HTTPS, бэкапы и даже без карты.
  Подходит, чтобы запустить панель и оба радара в одном stack; лимит CPU-секунд
  надо замерить на реальной нагрузке.
- **Bot-Hosting.net Free** — 256 MB RAM, 25% CPU, 512 MB, 1 deployment,
  продление вручную каждые 4 дня. Слишком мало для Node + 2 Python-процессов
  вместе; Starter+ €2.99/мес даёт 2 GB / 100% CPU / 4 deployment.
- **FadeHost Free** — 1 app, 256 MB, 0.25 vCPU, 3 GB `/data`, процесс не спит,
  но публичный адрес спит до первого запроса. Один app — мало для трёх процессов;
  Pro $9/мес даёт 4 app.
- **Raven Host** —   официальная страница не проверяется автоматически; данные только
  из Awesome-списка (24/7, 1 GB RAM, 5 GB, free forever). Рассматривать только
  после ручной проверки регистрации и условий.
- **Koyeb** — официальный pricing не показывает бесплатный always-on service;
  есть только Free 5h Postgres и платные Pro/Scale. Запись Awesome про Free Nano
  устарела/не подтверждена.
- **Zeabur** — Free план на официальной странице — управление своими серверами,
  CI 2C4G, 48h логи; $5 credit/мес из Awesome не подтверждён. Без своего
  сервера для 24/7 не подходит.

Рекомендация пользователю: сначала пробовать **Uppcoder Spark**; если 500
CPU-секунд/день не хватит — Bot-Hosting Starter+ или платный VDSina Амстердам
(оплата в рублях, европейский IP). В .env на хосте обязательно `SNIPER_HOST`
только safe IP/Tailscale, не `0.0.0.0`; `DRY_RUN=true` сохранять до тестов.

## Готовый пакет развёртывания для Uppcoder (08.12)

Добавлено:
- `deploy/uppcoder/.env.template` — безопасный шаблон без секретов; значения с пробелами
  (PORTALS_AUTH_TOKEN) должны быть в кавычках.
- `deploy/uppcoder/render_config.py` — собирает `arbitrage/config.py` из
  `config.example.py` + `.env`; токены не печатает, маскирует их в логах валидации,
  ставит щадящие Portals-настройки (60 c, 25 лотов, 1 поток, задержка 3 c) и
  `AUTO_BUY_ENABLED = True`.
- `deploy/uppcoder/install.sh` — venv, pip-зависимости, aportalsmp 1.3, npm ci,
  генерация config.py.
- `deploy/uppcoder/start.sh` — проверяет секреты, рендерит config.py и запускает
  панель; `AUTOSTART_BOTS=true` поднимает оба радара через bots.js.
- `sniper/api-server.js`: `SNIPER_PORT` теперь берётся ещё из `PORT` (PaaS),
  `0.0.0.0` разрешён только при `ALLOW_PUBLIC_BIND=true` **и** непустом
  `DASHBOARD_PASSWORD`; при `AUTOSTART_BOTS=true` боты стартуют сразу.
- `sniper/bots.js`: добавлен `autostart()`.
- `.gitignore`: добавлены `logs/`, `*.db`.

Проверено: bash -n, node --check, py_compile, рендер config.py в временном дереве
(значения не печатаются), отсутствие CJK/реальных токенов в новых файлах.
Локальный `config.py` и `.env` не перезаписывались.

Порядок на Uppcoder: залить репозиторий без `.env`/`config.py`/`node_modules`,
создать `.env` из шаблона, заполнить секреты, `bash deploy/uppcoder/install.sh`,
задать команду запуска `bash deploy/uppcoder/start.sh`, первые сутки смотреть
метрики CPU и логи при `DRY_RUN=true`.

## Перенос проекта на диск G (08.12.2026)

Активная папка проекта теперь `G:\gift-arb`. Перенос проверен:
- 755 файлов, 11 307 746 байт — совпадает с исходной папкой;
- SHA-256 ключевых файлов (`.env`, `arbitrage/config.py`, `sniper/api-server.js`,
  `sniper/bots.js`, `deploy/uppcoder/start.sh`) совпадают;
- `bash -n`, `node --check`, `py_compile` на G проходят;
- панель, запущенная из `G:\gift-arb`, отвечает `/health` с `dryRun: true`.

Старая папка `C:\Users\User\WorkBuddy AI\Claw\gift-arb` пока осталась: Windows
не даёт переименовать/удалить каталог, пока его удерживает процесс WorkBuddy
(доступ denied). После полного закрытия WorkBuddy её можно удалить вручную.
Запускать старую копию с C не нужно — активная только на G.

## Uppcoder: ссылка и готовый архив (08.12.2026)

Регистрация/вход: `https://portal.uppcoder.com/login` — можно войти через
Google, GitHub или email. Тариф Spark: `https://portal.uppcoder.com/pricing`.

Добавлен `deploy/uppcoder/bootstrap_node.sh`: если в стеке Uppcoder нет Node,
скрипт скачивает локальный Node 22 в `.runtime/node` и добавляет его в PATH.
`install.sh` вызывает его перед `npm ci`, `start.sh` тоже подхватывает этот PATH.

Собран чистый архив `G:\gift-arb-uppcoder.zip` (около 1.3 MB, 130 файлов).
В нём нет `.env`, `arbitrage/config.py`, `node_modules`, `.venv`, логов, БД и
`sniper/markets/mrkt.json`; `.env.template`, `start.sh` и `bootstrap_node.sh` есть.

## Uppcoder: как устроен контейнер на самом деле (08.12.2026)

Проверено в живом воркспейсе (`/home/uppcoder/app`, коммит `8a9c851`).

**Порт и путь.** nginx в контейнере слушает 80 и проксирует:
`/app/` → `127.0.0.1:8000/` (срезая префикс), `/streamlit/` → 8000,
`/gradio/` → 7860. Переменная `PORT` **пустая**, поэтому приложение обязано
слушать 8000: `SNIPER_PORT=8000`. Дефолтные 8787 снаружи недоступны.

**`/health` — ловушка.** `location /health` в nginx отдаёт `return 200 'OK'`
и до приложения не доходит. Проверять только `URL/app/health`. Прежний шаг
«открой URL + /health» на Uppcoder нерабочий по определению.

**Адрес панели.** `URL/app/dashboard` (внутри контейнера — `/dashboard`).
`location /` отдаёт статичную заглушку платформы из `~/.config/html`.

**Приложение не под supervisord.** В `~/.config/supervisord.conf` только
инфраструктура: nginx, ttyd, filebrowser, sshd, прокси, openvscode,
config_sync, skills_sync. Программы приложения там нет. Логи
`~/log/framework-stdout.log` и `framework-stderr.log` (на них смотрят симлинки
`app-output.log`, `app-server.log`) **не создавались** — значит фреймворк
платформы не запускал приложение ни разу. «Deployment Complete» означает
готовность воркспейса, а не работающее приложение.

**Установка зависимостей.** Python-стек встаёт целиком, включая
`rlottie-python` и `aportalsmp 1.3` (venv создаётся из pixi-python 3.15).
Две правки, без которых `install.sh` падал:
- `bootstrap_node.sh`: в образе нет `xz`, поэтому сначала тянется
  `node-*.tar.gz` (обычный `tar -xzf`), `.tar.xz` — только резерв при наличии `xz`.
- `install.sh`: `render_config.py` больше не валит установку — без токенов он
  выходит с кодом 2, а `config.py` нужен только на старте.

**Проверенная цепочка.** Панель, запущенная на 8000 с `SNIPER_HOST=127.0.0.1`,
отвечает через nginx: `/app/health` → `{"ok":true,"dryRun":true,...}`,
`/app/dashboard` → 200.

**Выбранный способ запуска — supervisord, не UI платформы.** `config-sync.sh`
не трогает `supervisord.conf`, `supervisorctl` работает, поэтому приложение
живёт под PID 1: `bash deploy/uppcoder/install_supervisor.sh` идемпотентно
добавляет `[program:giftarb]` (автостарт, автоперезапуск, логи в
`~/log/giftarb-*.log`) и делает `reread` + `update`. Токены берутся из `.env`
в корне проекта, а не из переменных окружения платформы — так не важно, куда
именно их inject'ит Uppcoder. После пересоздания контейнера конфиг может быть
перезаписан: тогда скрипт запускается заново.

**Ресурсы.** Spark: 2 GB диск — venv с scipy/pandas/scikit-learn + Node 22
занимают большую часть, следить за `df -h`. 500 CPU-секунд/день ≈ 0.58% ядра
непрерывно, для Node-панели и двух Python-радаров это впритык: на первом
прогоне ставить `PORTALS_SCAN_INTERVAL_SECONDS=300`, `MRKT_POLL_SECONDS=180`.

## Правила для тебя как ассистента

- Не выдумывай API маркетов: если эндпоинт не подтверждён — только захват через DevTools
  и шаблон `markets/<market>.json`.
- Не отключай предохранители и не ставь `DRY_RUN=false` без явной просьбы.
- Не логируй и не выводи в чат значения `BRIDGE_SECRET`, `DASHBOARD_PASSWORD`, токенов.
- Панель и API — только на 127.0.0.1, никогда на 0.0.0.0.
- Тексты в `.bat` — UTF-8 + `chcp 65001`, переводы строк CRLF.
- Перед выводами проверяй факты по файлам, а не по памяти.
