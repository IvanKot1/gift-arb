# INSTALL — пошагово, с нуля до реальной покупки

Инструкция для новичка. Каждый шаг: что делать → какая команда → что должно
появиться на экране. Если вывод не совпал — не иди дальше, смотри раздел 14.

Пути в примерах: `G:\gift-arb`. Если у тебя папка лежит в другом месте
(например `G:\projects\gift-arb` — если путь с пробелом),
просто подставляй свой путь **в кавычках**.

---

## Шаг 0. Что понадобится

| Что | Зачем | Где взять |
|-----|-------|-----------|
| Node.js 18+ | снайпер | nodejs.org (LTS) |
| Python 3.10+ | арбитражник | python.org (галочка "Add to PATH") |
| Git | клонировать репозитории | git-scm.com |
| Аккаунт Telegram с 1+ TON и 25+ Stars | покупки | — |
| Токен Portals | авторизация API | DevTools, см. шаг 5 |

Всё остальное (Express, aiohttp, aportalsmp) поставится командами.

---

## Шаг 1. Проверить, что окружение готово

Открой PowerShell (Win → набери `PowerShell` → Enter) и выполни по одной:

```powershell
node -v
npm -v
python --version
git --version
```

Должно быть примерно так:

```
v22.23.4
10.9.9
Python 3.13.14
git version 2.45.1
```

Если `node` или `python` не найдены — переустанови соответствующую программу
и **перезапусти PowerShell** (PATH обновляется только в новых окнах).

---

## Шаг 2. Создать рабочую папку

```powershell
mkdir G:\gift-arb
cd G:\gift-arb
```

Скопируй в `G:\gift-arb` из комплекта `gift-arb` эти файлы и папки:

```
.env.example
.gitignore
README.md
INSTALL.md
start-all.bat
start-all.ps1
stop-all.bat
```

---

## Шаг 3. Склонировать два бота

```powershell
cd G:\gift-arb
git clone https://github.com/Elchin-bit/nft-arbitrage-bot.git arbitrage
git clone https://github.com/alexopsec/telegram-gift-sniper.git sniper
```

Проверка:

```powershell
dir
```

Должны появиться папки `arbitrage`, `sniper` рядом с `start-all.bat`.

> Если боты уже настроены и лежат в других местах — просто скопируй файлы
> моста (шаг 4) в них. Имена файлов не пересекаются, ничего не затрётся.

---

## Шаг 4. Скопировать файлы моста

Из комплекта — в склонированные папки:

```powershell
# в снайпер
copy sniper\api-server.js    sniper\
copy sniper\executor.js      sniper\
copy sniper\guard.js         sniper\
copy sniper\logger.js        sniper\
copy sniper\run.bat          sniper\
copy sniper\test-signal.js   sniper\
copy sniper\test-security.js sniper\
xcopy sniper\markets  sniper\markets\ /E /I
xcopy sniper\tools    sniper\tools\   /E /I

# в арбитражник
copy arbitrage\signal_bridge.py   arbitrage\
copy arbitrage\test_bridge.py     arbitrage\
copy arbitrage\PATCH_main_py.md   arbitrage\
copy arbitrage\run.bat            arbitrage\
```

Итоговая структура:

```
G:\gift-arb\
├── .env
├── start-all.bat
├── arbitrage\
│   ├── main.py            (из репозитория)
│   ├── signal_bridge.py   ← наш
│   ├── PATCH_main_py.md   ← наш
│   └── ...
└── sniper\
    ├── index.js           (из репозитория)
    ├── api-server.js      ← наш
    ├── executor.js        ← наш
    ├── guard.js           ← наш
    ├── markets\mrkt.json  ← наш
    └── tools\from-curl.js ← наш
```

---

## Шаг 5. Создать `.env` и секрет

### 5.1 Скопировать шаблон

```powershell
cd G:\gift-arb
copy .env.example .env
```

### 5.2 Сгенерировать секрет

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Получишь строку вида `d20a93e376909d13...` (64 символа). Скопируй её.

### 5.3 Вписать в `.env`

Открой `G:\gift-arb\.env` Блокнотом и замени строку:

```ini
BRIDGE_SECRET=change_me_to_64_hex_chars
```

на свою. Остальное пока не трогай — `DRY_RUN=true` уже стоит.

### 5.4 Взять токен Portals

1. Открой https://portal-market.com в браузере, залогинься через Telegram.
2. F12 → вкладка **Network** → фильтр **Fetch/XHR**.
3. Обнови страницу (F5), кликни любой запрос к `portal-market.com/api/...`.
4. Справа **Headers → Request Headers** → найди строку `authorization:`.
5. Скопируй её значение целиком (длинная строка) в `.env`:

```ini
PORTALS_AUTH_TOKEN=сюда_значение_authorization
```

> Токен живёт ограниченно. Когда снайпер начнёт отвечать `no_token` или 401 —
> повтори 5.4 и перезапусти окно SNIPER-API.

---

## Шаг 6. Установить зависимости

### 6.1 Node.js

```powershell
cd G:\gift-arb\sniper
npm install
```

Ожидаемо: `added 69 packages` (или похожее). Появится папка `node_modules`.

### 6.2 Python

```powershell
cd G:\gift-arb\arbitrage
pip install -r requirements.txt
```

### 6.3 Библиотека Portals

Она уже есть на PyPI, поэтому ставится обычной командой:

```powershell
cd G:\gift-arb\arbitrage
pip install aportalsmp
```

Проверка:

```powershell
python -c "import aportalsmp; print('aportalsmp OK')"
```

Должно вывести `aportalsmp OK`. Если pip по какой-то причине не видит пакет —
запасной путь из README репозитория:

```powershell
git clone https://github.com/bleach-hub/aportalsmp.git _aportalsmp
xcopy _aportalsmp\aportalsmp .\aportalsmp\ /E /I
```

> В оригинальном `requirements.txt` не хватало `rlottie-python` — без него бот
> падает с `ModuleNotFoundError` ещё до старта. Я добавил строку в файл, но если
> ставил зависимости раньше — доставь отдельно: `pip install rlottie-python`.

---

## Шаг 7. Заполнить `config.py` арбитражника

Если ты выполнил шаг 3, в папке уже лежит `config.example.py`. Скопируй его:

```powershell
cd G:\gift-arb\arbitrage
copy config.example.py config.py
```

Открой `config.py` и замени три заглушки:

| Строка | Что вписать | Где взять |
|--------|-------------|-----------|
| `TELEGRAM_BOT_TOKEN` | токен бота | @BotFather → `/newbot` |
| `TELEGRAM_CHAT_ID` | твой numeric id | @userinfobot |
| `PORTALS_AUTH_TOKEN` | то же значение, что в `.env` | DevTools → заголовок `authorization` |

Пока эти три строки содержат `YOUR_..._HERE`, бот при запуске печатает
`🚨 CONFIGURATION ERRORS` и **не выходит** — окно просто висит. Это не поломка,
это защита от запуска без токенов.

### 7.1 Согласовать лимиты двух ботов (важно)

У радара и снайпера **разные** настройки цены, и по умолчанию они спорят:

| Где | Параметр | По умолчанию | Что значит |
|---|---|---|---|
| `arbitrage\config.py` | `MAX_PRICE_TON` | `40` | до какой цены радар вообще смотрит лоты |
| `.env` | `MAX_PRICE_PER_TX` | `5` | дороже этого снайпер покупать откажется |

Итог: лоты за 5–40 TON радар найдёт, пришлёт в Telegram, а снайпер ответит
`PRICE_TOO_HIGH`. Логи шумят, панель показывает отказы. Поставь одинаково:

```python
# arbitrage\config.py
MAX_PRICE_TON = 5
```

Ещё две настройки в `config.py` **фактически не работают** (это баг самого
репозитория, не моста):

- `MIN_PROFIT_PERCENT` — анализатор игнорирует его и использует жёстко
  зашитый порог `MIN_PROFIT_THRESHOLD = 20` в `analyzers/profit_analyzer.py`.
- `MAX_RISK_SCORE` — нигде не проверяется; к тому же в докстринге шкала 0–100,
  а реально код кладёт `risk_score = 1.0 - confidence`, то есть 0–1.

Практический вывод: порог прибыли меняется только правкой
`MIN_PROFIT_THRESHOLD` в анализаторе, а `confidence` всегда равен 0.8 или 0.85 —
поэтому фильтр `MIN_CONFIDENCE` в снайпере ничего не отсекает. Он остаётся
страховкой на случай, если анализатор начнёт считать уверенность иначе.

---

## Шаг 8. Пропатчить арбитражник (4 правки)

Открой `arbitrage\PATCH_main_py.md` — там точные места. Кратко:

| Файл | Что добавить |
|------|--------------|
| `config.py` | `AUTO_BUY_ENABLED`, `SNIPER_URL`, `SNIPER_WEBHOOK_SECRET` |
| `main.py` (импорты) | `from signal_bridge import SniperBridge` |
| `main.py` → `__init__` | `self.bridge = SniperBridge()` |
| `main.py` → `_handle_profitable_opportunity` | вызов `await self.bridge.send_opportunity(...)` |
| `main.py` → `shutdown` | `await self.bridge.close()` |

Проверка синтаксиса после правок:

```powershell
cd G:\gift-arb\arbitrage
python -c "import ast; ast.parse(open('main.py', encoding='utf-8').read()); print('main.py OK')"
```

---

## Шаг 9. Первый запуск API

Открой **отдельное** окно PowerShell:

```powershell
cd G:\gift-arb\sniper
node api-server.js
```

Ожидаемый вывод:

```
[2026-12-07 19:50:01] INFO  API снайпера слушает http://127.0.0.1:8787
[2026-12-07 19:50:01] INFO  Режим: DRY_RUN (покупки НЕ совершаются)
[2026-12-07 19:50:01] INFO  Лимиты: 5 TON/лот, 50 TON/день, 10 покупок/час
```

Окно не закрывай. Проверь в браузере: http://127.0.0.1:8787/health

```json
{
  "ok": true,
  "dryRun": true,
  "uptime": 12,
  "markets": {
    "portals": { "configured": true },
    "mrkt": { "enabled": false, "configured": false }
  }
}
```

`configured: true` у portals значит токен подхватился.
`mrkt: enabled false` — так и должно быть, настроим в шаге 11.

### 9.1 Включить веб-панель

В `.env` добавь строку (свой пароль, не копируй пример):

```ini
DASHBOARD_PASSWORD=твой_пароль_для_панели
```

Перезапусти окно API (Ctrl+C → `node api-server.js`). В логе появится:

```
INFO  Панель: http://127.0.0.1:8787/dashboard  (пароль из DASHBOARD_PASSWORD)
```

Открой в браузере http://127.0.0.1:8787/dashboard, введи пароль.

Что должно быть на экране:

- сверху бейдж `DRY-RUN · без денег` (пока не переключишь `DRY_RUN=false`);
- четыре карточки: потрачено, сделок, отклонено, средний ROI;
- журнал сигналов — пока пустой, заполнится после шага 9;
- справа площадки, лимиты, причины отказов;
- кнопка **Пауза** — стоп-кран: сигналы приходят, покупки отклоняются.

Если вместо этого «Панель выключена» — переменная не подхватилась:
проверь, что строка в `.env` без пробелов вокруг `=`, и перезапусти сервер.

---

## Шаг 10. Три теста (деньги не тратятся)

В третьем окне PowerShell:

```powershell
cd G:\gift-arb\sniper

# 1. прямой сигнал
node test-signal.js
# ожидаемо: "← HTTP 200" и "status": "dry_run"

# 2. защита
node test-security.js
# ожидаемо: 7 строк PASS и "Все проверки пройдены."

# 3. мост из Python
cd G:\gift-arb\arbitrage
python test_bridge.py
# ожидаемо: Ответ снайпера: {'ok': True, 'status': 'dry_run', ...}
```

В окне API при этом появляются строки `BUY   ГОТОВО ... (DRY_RUN)`.

Если все три зелёные — связка Portals→покупка работает. Дальше MRKT.

---

## Шаг 11. Подключить MRKT

### 10.1 Сначала пойми ограничение

Арбитражник сканирует **только Portals**. Значит лотов MRKT он не видит и
сигналов по ним не создаёт. Поле `market` в сигнале говорит снайперу
«где покупать», но не «где искать».

Отсюда три рабочих варианта:

| Вариант | Что делать | Когда подходит |
|---------|-----------|----------------|
| **A. Вручную (сегодня)** | сигнал из консоли `tools/buy-now.js` | быстро проверить, что покупка на MRKT вообще проходит |
| **B. Полный автомат** | дописать в арбитражник сканер MRKT (тот же приём: поймать поисковый запрос в DevTools) | нужен настоящий автоснайп MRKT |
| **C. Гибрид** | радар ищет на Portals, но при `market` из сигнала можно переопределить площадку | редко, id лотов на разных маркетах не совпадают |

Ниже — вариант A (он же фундамент для B: шаблон запроса нужен в обоих случаях).

### 10.2 Поймать реальный запрос покупки

1. Открой MRKT в браузере, залогинься.
2. F12 → **Network** → фильтр **Fetch/XHR**, включи галочку **Preserve log**.
3. Купи **самый дешёвый** лот руками (1–2 TON).
4. Найди в списке запрос, который сработал в момент покупки (обычно `POST`,
   в имени есть `buy`, `purchase`, `order`, `gift`).
5. Правый клик по нему → **Copy → Copy as cURL (bash)**.

### 10.3 Превратить cURL в шаблон

```powershell
cd G:\gift-arb\sniper
node tools/from-curl.js "ВСТАВЬ_СЮДА_CURL" --market mrkt
```

Ожидаемо:

```
Готово: markets/mrkt.json
Что проверить руками:
  - поле "price" заменено на "{{price}}"
  - заголовок "authorization" заменён на {{token}}
```

### 10.4 Проверить файл глазами

Открой `sniper\markets\mrkt.json`. Должно быть:

```json
{
  "enabled": false,
  "method": "POST",
  "url": "https://.../api/.../buy",
  "headers": { "authorization": "{{token}}", "content-type": "application/json" },
  "body": "{\"giftId\":\"{{nft_id}}\",\"price\":\"{{price}}\"}",
  "price_multiplier": 1
}
```

Правила:
- `{{nft_id}}` — на месте id лота, `{{price}}` — на месте цены, `{{token}}` — на месте токена;
- если в теле остался живой UUID или конкретная цена — замени руками;
- если API ждёт цену в нанотонах (`1850000000` вместо `1.85`) — поставь
  `"price_multiplier": 1000000000`;
- если API ждёт цену числом, а не строкой — убери кавычки вокруг `{{price}}`.

### 10.5 Положить токен в `.env`

В `markets/mrkt.json` токена нет — только `{{token}}`. Само значение:

```ini
MRKT_AUTH_TOKEN=значение_authorization_из_того_же_запроса
```

### 10.6 Включить и проверить без денег

```ini
# markets/mrkt.json
"enabled": true
```

`DRY_RUN` в `.env` оставь `true`. Перезапусти окно API (Ctrl+C → `node api-server.js`)
и проверь:

```powershell
cd G:\gift-arb\sniper
node test-signal.js --market mrkt
```

Ожидаемо: `HTTP 200`, `status: dry_run`, а в окне API — строка
`[DRY_RUN] Купил бы лот ... на mrkt за 4.2 (POST https://.../buy)`.
Если в логе видно правильный URL и тело — шаблон собран верно.

### 10.7 Первая реальная покупка на MRKT (вариант A)

1. В `.env`: `DRY_RUN=false`, перезапусти API.
2. Найди в интерфейсе MRKT лот, который готов купить, скопируй его id
   (в URL карточки или в DevTools → Response списка лотов, поле `id`/`nftId`).
3. Отправь сигнал:

```powershell
cd G:\gift-arb\sniper
node tools/buy-now.js --market mrkt --nft-id <ID_ЛОТА> --price 4.2 --gift "Delicious Cake"
```

4. Смотри ответ: `200 / bought` — куплено; `409` — сработал предохранитель
   (цена выше лимита, дубль, бюджет); `502` — маркет отказал, смотри `raw` в ответе.

Если получилось — механизм рабочий, и вариант B (сканер) делается по тому же
принципу: ловишь в DevTools **поисковый** запрос MRKT, повторяешь его в цикле,
сравниваешь цену с флором, при выгоде отправляешь сигнал снайперу.

---

## Шаг 12. Переход на реальные деньги (Portals)

Только после 2–3 дней наблюдения за DRY_RUN-логами:

```ini
# .env
DRY_RUN=false
MAX_PRICE_PER_TX=5
DAILY_BUDGET_TON=20      # начни с малого
MAX_BUYS_PER_HOUR=3
```

Перезапусти API. В логе появится `*** РЕАЛЬНЫЕ ПОКУПКИ ***`.

Затем подними арбитражник:

```powershell
cd G:\gift-arb\arbitrage
python main.py
```

Или всё сразу: двойной клик по `start-all.bat`.

---

## Шаг 13. Автозапуск при включении ПК (необязательно)

1. `Win + R` → `shell:startup` → Enter.
2. Правый клик → **Создать → Ярлык**.
3. В поле «Расположение»: `G:\gift-arb\start-all.bat`.
4. Готово: при входе в Windows поднимутся оба окна.

Останавливать — `stop-all.bat`.

---

## Шаг 14. Ежедневная работа

| Что смотреть | Где |
|---|---|
| Сколько потрачено сегодня | http://127.0.0.1:8787/stats |
| Что покупалось | `sniper\logs\app-ГГГГ-ММ-ДД.log` |
| Отказы и причины | там же, строки `WARN` и `Отклонено предохранителем` |
| Сигналы арбитражника | окно ARBITRAGE-BOT |

Типовой день: утром проверить `/stats` (бюджет не съеден?), вечером глянуть
лог на `DUPLICATE`/`COOLDOWN` — если их много, лимиты слишком мягкие.

---

## Шаг 15. Частые ошибки

| Сообщение | Причина | Что делать |
|---|---|---|
| `BRIDGE_SECRET не задан` | `.env` нет или секрет остался `change_me` | шаг 5 |
| `EADDRINUSE :8787` | порт занят старым процессом | `stop-all.bat` или закрой окно |
| `Снайпер недоступен по http://127.0.0.1:8787` | API не запущен | шаг 9 |
| `401 bad signature` | секреты в Python и Node разные, либо сбиты часы | сверь `.env`, включи синхронизацию времени |
| `409 DUPLICATE` | этот лот уже обрабатывался | норма, жди TTL 180 мин |
| `409 PRICE_TOO_HIGH` | цена выше `MAX_PRICE_PER_TX` | подними лимит осознанно |
| `409 DAILY_BUDGET` | дневной лимит исчерпан | ждать суток или поднять лимит |
| `422 validation failed` | ROI/confidence/risk не прошли порог | смотри `details` в ответе |
| `502 not_configured` (mrkt) | шаблон не заполнен | шаг 11.3–11.4 |
| `502 disabled` (mrkt) | `enabled: false` | поставь `true` |
| `no_token` | пустой `PORTALS_AUTH_TOKEN` | шаг 5.4 |
| `ModuleNotFoundError: aportalsmp` | библиотека не в папке бота | шаг 6.3 |

---

## Чек-лист перед первой реальной покупкой

- [ ] `DRY_RUN=true` прожил хотя бы сутки, логи просмотрены
- [ ] `/stats` показывает `spentTon: 0` и адекватный `dailyBudgetTon`
- [ ] `MAX_PRICE_PER_TX` не больше суммы, которую готов потерять на одном лоте
- [ ] `test-security.js` — все 7 PASS
- [ ] `.env` и `session.txt` в `.gitignore` (не уехали в GitHub)
- [ ] понимаешь, что `target_price` — прогноз, а не гарантия продажи
