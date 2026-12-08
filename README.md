# gift-arb — связка «Арбитражник (Python) → Снайпер (Node.js)»

Два бота, один общий `.env`, обмен по HTTP на localhost.
Арбитражник находит лот → отправляет подписанный POST → снайпер проверяет
лимиты и покупает.

---

## 0. Что я нашёл в исходниках (важно прочитать)

Я скачал и прочитал код обоих репозиториев, а не только README. Три факта,
которые меняют план:

1. **В `alexopsec/telegram-gift-sniper` НЕТ функции покупки.**
   Вся папка `utils/` — это три файла: `telegramClient.js` (подключение к
   Telegram по MTProto + сохранение сессии), `marketManager.js` и `index.js`.
   `marketManager.startMarketMonitoring()` — заглушка: спрашивает маркет и
   подарок, печатает `[Market] Started monitoring "X" on market "Y".....`
   и возвращает управление. Ни поиска лотов, ни вызова API покупки там нет.
   Плюс `index.js` содержит имитацию загрузки (`Math.random() * 30000 + 35000`
   мс прогресс-бар). То есть это TUI-каркас, а не рабочий снайпер.

   → Поэтому покупающий слой написан здесь заново: `sniper/executor.js`.
     Он бьёт напрямую в REST API Portals — того же маркетплейса, который
     сканирует арбитражник. Это даже правильнее: сигнал и покупка на одной
     площадке, нет расхождения цен между маркетами.

2. **`aportalsmp` умеет покупать.** В библиотеке есть
   `gifts.buy(nft_id, price, authData)` → `POST https://portal-market.com/api/nfts`
   с телом `{"nft_details":[{"id":"<uuid>","price":"1.85"}]}`.
   Именно этот запрос воспроизводит `executor.js`.

3. **Арбитражник отдаёт всё нужное для сигнала.**
   `gift.id` (UUID лота), `gift.price`, `gift.name`, `gift.number`,
   `analysis.profit_percent`, `analysis.target_price`, `analysis.confidence`,
   `analysis.risk_score`, `analysis.strategy`. Мост берёт их напрямую.

Ещё: `telegram-gift-sniper` требует минимум 1 TON и 25 Stars на аккаунте,
а в `index.js` (строка ~349) есть опечатка `await delay(200); z` — при выходе
из меню вылетает `ReferenceError: z is not defined`. На работу моста не влияет,
но если будешь пользоваться его TUI — имей в виду.

---

## 1. Архитектура

```
┌─────────────────────────────┐        ┌──────────────────────────────┐
│  ARBITRAGE BOT (Python)     │        │  SNIPER API (Node.js)        │
│  main.py + monitors/portals │        │  api-server.js :8787         │
│                             │        │                              │
│  нашёл лот, ROI > 20%       │        │  1. токен + HMAC-подпись     │
│         │                   │        │  2. валидация сигнала        │
│         ▼                   │  POST  │  3. предохранители (guard)   │
│  signal_bridge.py ──────────┼───────▶│  4. executor.buyPortals()    │
│  (HMAC-SHA256, 10 c таймаут)│ /buy   │  5. лог + ответ              │
└─────────────────────────────┘        └───────────────┬──────────────┘
         │                                             │
         ▼                                             ▼
   Telegram-уведомление                    POST https://portal-market.com/api/nfts
   (как раньше)                            (реальная покупка лота)
```

Оба процесса — обычные консольные приложения на одной машине.
Никакого Docker, никаких брокеров, никаких внешних портов.
Связь — один HTTP-запрос на `127.0.0.1`.

Почему HTTP, а не «просто файл/БД/очередь»:
- покупка должна быть синхронной — снайпер сразу отвечает «купил / отказал»,
  и это видно в логе арбитражника;
- HTTP на localhost — самый простой способ, который понимают оба языка
  без единой сторонней библиотеки-брокера;
- легко тестировать: `curl` / `test-signal.js` / `test_bridge.py`.

---

## 2. Структура проекта

```
gift-arb\
├── .env                     ← ОДИН файл секретов для обоих ботов
├── .env.example             ← шаблон, копируется в .env
├── INSTALL.md               ← подробная установка с нуля, по пунктам
├── start-all.bat            ← поднять всё одним двойным кликом
├── start-all.ps1            ← то же на PowerShell
├── stop-all.bat             ← погасить всё
│
├── sniper\                  ← Node.js, «руки»
│   ├── api-server.js        ← Express-сервер: сигналы + панель
│   ├── dashboard.html       ← веб-интерфейс (статистика, журнал, стоп-кран)
│   ├── stats.js             ← журнал событий + агрегаты для панели
│   ├── auth.js              ← вход в панель: cookie, лимит попыток
│   ├── executor.js          ← реальная покупка: Portals + адаптер по шаблону
│   ├── guard.js             ← лимиты, бюджет, dedupe, пауза
│   ├── logger.js            ← логи в консоль + logs\app-*.log
│   ├── state.json           ← создаётся сам: расходы, купленные лоты, пауза
│   ├── data\                ← создаётся сам: events-ГГГГ-ММ-ДД.jsonl
│   ├── package.json
│   ├── markets\             ← шаблоны покупки: mrkt.json, README.md
│   ├── tools\               ← from-curl.js (cURL → шаблон), buy-now.js (сигнал вручную)
│   ├── test-signal.js       ← «выстрелить» тестовым сигналом
│   ├── test-security.js     ← проверить, что защита работает
│   └── run.bat
│
├── docs\                    ← скриншоты панели (light / dark / пауза)
│
└── arbitrage\               ← Python, «глаза»
    ├── signal_bridge.py     ← НОВЫЙ файл: отправка сигнала
    ├── test_bridge.py       ← проверка моста без бота
    ├── PATCH_main_py.md     ← что и куда вставить в main.py
    └── run.bat
```

Папки `sniper\` и `arbitrage\` — это твои уже склонированные репозитории.
Скопируй в них файлы из этого комплекта (не наоборот).

---

## 3. Установка — по шагам

### Шаг 1. Разложить файлы

```powershell
# создай рабочую папку, например G:\gift-arb
# в неё положи .env.example, start-all.bat, start-all.ps1, stop-all.bat

# склонируй ботов внутрь
cd G:\gift-arb
git clone https://github.com/Elchin-bit/nft-arbitrage-bot.git arbitrage
git clone https://github.com/alexopsec/telegram-gift-sniper.git sniper

# скопируй файлы моста
copy <путь>\sniper\*.*            sniper\
copy <путь>\arbitrage\*.py        arbitrage\
copy <путь>\arbitrage\PATCH_main_py.md arbitrage\
```

> Если папки уже есть и настроены — просто скопируй файлы поверх,
> они не пересекаются с существующими именами.

### Шаг 2. Создать `.env`

```powershell
cd G:\gift-arb
copy .env.example .env

# сгенерировать секрет
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Вставь полученную строку в `.env` → `BRIDGE_SECRET=...`
и туда же свой `PORTALS_AUTH_TOKEN` (тот же, что в `config.py` арбитражника).

### Шаг 3. Поставить зависимости

```powershell
cd G:\gift-arb\sniper
npm install

cd G:\gift-arb\arbitrage
pip install -r requirements.txt
# aportalsmp ставится не из pip:
git clone https://github.com/bleach-hub/aportalsmp
copy /r aportalsmp\aportalsmp .\
```

### Шаг 4. Пропатчить арбитражник

Открой `arbitrage\PATCH_main_py.md` — там 4 маленькие правки
(`__init__`, `_handle_profitable_opportunity`, `shutdown`, `config.py`).
Без них бот не будет знать про мост.

### Шаг 5. Проверить связку БЕЗ денег

В `.env` обязательно `DRY_RUN=true`.

```powershell
# терминал 1
cd G:\gift-arb\sniper
node api-server.js

# терминал 2
cd G:\gift-arb\sniper
node test-signal.js      # должен ответить status: dry_run

cd G:\gift-arb\arbitrage
python test_bridge.py    # то же самое, но через Python-мост

cd G:\gift-arb\sniper
node test-security.js    # 7 проверок: все атаки должны быть отклонены
```

Все три зелёные — связка работает.

### Шаг 6. Запуск в бой

```powershell
# вариант А — двойной клик
G:\gift-arb\start-all.bat

# вариант Б — PowerShell
cd G:\gift-arb
powershell -ExecutionPolicy Bypass -File .\start-all.ps1

# вариант В — вручную, два окна
# окно 1:  cd G:\gift-arb\sniper    && node api-server.js
# окно 2:  cd G:\gift-arb\arbitrage && python main.py
```

Открой `http://127.0.0.1:8787/health` в браузере — увидишь `{"ok":true,...}`.

### Шаг 7. Включить реальные покупки

Только когда 2–3 дня посмотрел на DRY_RUN-логи и понял, сколько сигналов
приходит и какие цены:

```ini
DRY_RUN=false
```

Перезапусти окно SNIPER-API. В логе появится
`*** РЕАЛЬНЫЕ ПОКУПКИ ***`.

---

## 4. Формат сигнала (контракт между ботами)

```json
{
  "signal_id": "uuid",
  "source": "nft-arbitrage-bot",
  "market": "portals",
  "nft_id": "2dd43a95-7682-4bab-b3cd-3e2b107a8436",
  "gift_name": "Delicious Cake",
  "model": "Delicious Cake",
  "backdrop": "Midnight Blue",
  "number": 420,
  "price_ton": 15.0,
  "max_price_ton": 15.3,
  "target_price_ton": 19.5,
  "profit_percent": 25.3,
  "profit_ton": 3.79,
  "strategy": "Premium backdrop",
  "confidence": 0.85,
  "risk_score": 0.2,
  "reasoning": "..."
}
```

Заголовки:
```
Content-Type: application/json
x-api-token: <BRIDGE_SECRET>
x-timestamp: <unix seconds>
x-signature: HMAC_SHA256(BRIDGE_SECRET, "<timestamp>.<raw body>")
```

Ответы снайпера:

| Код | Что значит |
|-----|-----------|
| 200 | куплено (или `dry_run`) |
| 401 | неверный токен / подпись / просроченный timestamp |
| 409 | предохранитель: `PRICE_TOO_HIGH`, `DAILY_BUDGET`, `HOURLY_LIMIT`, `COOLDOWN`, `DUPLICATE` |
| 422 | сигнал не прошёл валидацию (низкий ROI, цель ниже цены и т.п.) |
| 502/504 | Portals отказал / сеть |
| 502 `not_configured` / `disabled` | MRKT: шаблон не заполнен или `enabled: false` |

---

## 4.1 Площадки: Portals и MRKT

| `market` в сигнале | Как реализовано | Статус |
|---|---|---|
| `portals` | жёстко в `executor.js` → `POST portal-market.com/api/nfts` | проверено по исходникам `aportalsmp` |
| `mrkt` | универсальный адаптер по шаблону `markets/mrkt.json` | настраивается один раз вручную |
| `tonnel`, `getgems` | тот же адаптер, нужен свой `markets/<market>.json` | заготовка |

**Почему MRKT не «просто ещё один URL».** У MRKT нет публичной документации
на API покупки, поэтому выдумывать эндпоинт нельзя — он либо не тот, либо
с другим форматом тела, и ты узнаешь об этом только когда деньги уже ушли.
Поэтому сделан адаптер: ты один раз ловишь реальный запрос покупки в DevTools,
конвертируешь его в шаблон, и снайпер повторяет ровно этот запрос.

Настройка в три команды:

```powershell
cd G:\gift-arb\sniper
node tools/from-curl.js "сюда cURL из DevTools" --market mrkt
# затем: MRKT_AUTH_TOKEN в .env, "enabled": true в markets/mrkt.json
node test-signal.js --market mrkt
```

Полная процедура с картинками действий — `INSTALL.md`, шаг 11.

**Важное ограничение.** Арбитражник сканирует только Portals, поэтому лотов
MRKT он не видит. Поле `market` отвечает за «где купить», а не «где искать».
Пока сканер MRKT не дописан, покупать там можно вручную:

```powershell
node tools/buy-now.js --market mrkt --nft-id <ID> --price 4.2 --gift "Delicious Cake"
```

Все предохранители (лимит на лот, бюджет, dedupe, подпись) при этом работают
точно так же, как для автосигналов.

---

## 5. Защита — четыре слоя

1. **Сеть.** `app.listen(port, '127.0.0.1')` — сокет слушает только петлевой
   интерфейс. Снаружи, даже зная порт, подключиться нельзя. Плюс Windows
   Firewall по умолчанию не пускает входящие — второй барьер.
2. **Токен.** Заголовок `x-api-token` сравнивается через
   `crypto.timingSafeEqual` (защита от timing-атак), а не `===`.
3. **Подпись + время.** `HMAC-SHA256` от `timestamp.body`. Подпись живёт
   120 секунд → перехваченный запрос нельзя повторить (replay).
   Без секрета подделать тело невозможно.
4. **Предохранители (`guard.js`).** Даже если сигнал валиден:
   максимум за лот, дневной бюджет, N покупок в час, пауза между покупками,
   запрет повторной покупки того же `nft_id` (TTL 180 мин).
   Состояние в `state.json` — перезапуск не обнуляет лимиты.

Дополнительно: `BRIDGE_SECRET` не хранится в коде, только в `.env`.
Добавь `.env`, `state.json`, `logs/`, `session.txt` в `.gitignore` —
иначе токен Portals и Telegram-сессия уедут в публичный репозиторий.

---

## 5.1 Веб-панель

Открывается на этом же порту: **http://127.0.0.1:8787/dashboard**

Вход — по строке `DASHBOARD_PASSWORD` из `.env`. Если строка не задана,
панель отвечает «Панель выключена» и просит её добавить.

Что внутри:

| Блок | Что показывает |
|------|----------------|
| Режим | `DRY-RUN` (жёлтый) или `РЕАЛЬНЫЕ ПОКУПКИ` (красный), аптайм |
| Потрачено сегодня | сумма + прогресс-бар бюджета (зелёный → жёлтый → красный) |
| Сделок / Отклонено | сколько прошло и сколько отсекли предохранители |
| Средний ROI | средний профит сделок и прогноз прибыли в TON |
| Журнал сигналов | последние 80: время, лот, маркет, цена, ROI, итог, причина отказа |
| Сделки по часам | гистограмма 24 часа — видно, когда радар активен |
| Площадки | portals / mrkt / tonnel: готов / выключен / не настроен |
| Лимиты | все текущие ограничения на одном экране |
| Причины отказов | топ причин: дубли, бюджет, кулдаун, цена |
| Стоп-кран | кнопка «Пауза» — сигналы продолжают приходить, но покупки отклоняются с кодом `PAUSED` |

Данные обновляются каждые 2,5 с. Тема — светлая или тёмная, по настройке Windows.
Скриншоты: `docs/dashboard-light.png`, `docs/dashboard-dark.png`, `docs/dashboard-paused.png`.

**Как устроена защита панели:**

1. Сервер слушает только `127.0.0.1` — из сети панель недоступна.
2. Вход по паролю, в cookie уходит не пароль, а HMAC-подпись с временем жизни 12 ч.
3. `httpOnly` + `SameSite=Strict` — JS страницы не прочитает cookie, сторонний сайт её не отправит.
4. 5 попыток входа на 5 минут с одного адреса, потом `429`.
5. Изменяющие запросы (`/api/control`) требуют заголовок `x-csrf: 1` — обычная форма с чужого сайта его не поставит.
6. В ответах API нет токенов и секретов — только цифры и статусы.

---

## 6. Риски, о которых нужно знать

- **Цена могла измениться.** Пока сигнал летел, лот могли купить или
  переставить цену. Portals отклонит покупку по несовпадающей цене —
  это безопасный отказ, а не потеря денег.
- **Автопокупка не проверяет, что вещь реально стоит `target_price`.**
  `target_price` — это прогноз аналитика, а не гарантия продажи.
  Поэтому сначала DRY_RUN и ручная сверка 10–20 сигналов.
- **Токен Portals живёт ограниченно.** Когда начнёт отдавать 401 —
  обнови `PORTALS_AUTH_TOKEN` (DevTools → Network → заголовок `Authorization`).
- **Один аккаунт = одна сессия.** Не запускай снайпер в двух окнах.
- **Это не финансовый совет.** Автоматическая покупка цифровых подарков —
  операция с реальными деньгами и без гарантии прибыли.

---

## 7. Если что-то не работает

| Симптом | Причина / решение |
|---------|-------------------|
| `EADDRINUSE :8787` | Порт занят. Закрой старое окно или `stop-all.bat` |
| `BRIDGE_SECRET не задан` | Не создан `.env` или секрет остался `change_me...` |
| В логе `Снайпер недоступен` | Окно SNIPER-API не запущено или другой порт в `.env` |
| `401 bad signature` | Разные секреты в Python и Node, либо часы сбиты |
| `409 DUPLICATE` | Этот лот уже обрабатывался — это норма |
| `502 not_implemented` | Сигнал пришёл с `market: tonnel/getgems` — реализуй `buyTonnel` в `executor.js` |
| `no_token` | Пустой `PORTALS_AUTH_TOKEN` в `.env` |

Логи: `sniper\logs\app-YYYY-MM-DD.log`.
