# Куда именно вставлять код в арбитражник

Файл `signal_bridge.py` уже лежит в этой папке. Осталось 3 правки в самом боте.
Открывай файлы в VS Code / Notepad++ — правки маленькие.

---

## Правка 1 — `config.py` (в корне арбитражника)

Добавь в конец файла:

```python
# ============================================================
# МОСТ К СНАЙПЕРУ (автопокупка)
# ============================================================
AUTO_BUY_ENABLED = True          # False = только уведомления, как раньше
SNIPER_URL = "http://127.0.0.1:8787"
# Тот же секрет, что BRIDGE_SECRET в gift-arb/.env
SNIPER_WEBHOOK_SECRET = "сюда_вставь_значение_BRIDGE_SECRET"
```

> Мост читает `.env` сам, поэтому эти строки нужны только если ты хочешь
> управлять флагом из `config.py`. Достаточно, чтобы `AUTO_BUY_ENABLED=True`
> было либо в `.env`, либо здесь.

---

## Правка 2 — `main.py`, метод `__init__` класса `NFTGiftBot`

Найди (примерно строка 94):

```python
    def __init__(self):
        """Initialize bot components and performance tracking."""
        self.db = Database(config.DATABASE_PATH)
        self.portals_monitor = PortalsMonitor()
        self.notifier = TelegramNotifier()
        self.analyzer = ProfitAnalyzer()
```

Добавь **одну строку** в конце этого блока:

```python
        self.bridge = SniperBridge()        # <-- НОВОЕ: мост к снайперу
```

И в самом верху `main.py`, рядом с остальными импортами:

```python
from signal_bridge import SniperBridge
```

---

## Правка 3 — `main.py`, метод `_handle_profitable_opportunity`

Найди этот блок (примерно строка 314):

```python
            # Send notification
            success = await self.send_notification(gift, analysis)

            # Track result
            if success:
                logger.info("✅ Notification sent successfully")
                self.stats['successful_notifications'] += 1
            else:
                logger.error("❌ Failed to send notification")
                self.stats['failed_notifications'] += 1
```

Сразу **после** этого блока (перед `# Log detailed summary`) вставь:

```python
            # ------------------------------------------------------------
            # НОВОЕ: передаём сигнал снайперу на автоматическую покупку
            # ------------------------------------------------------------
            if config.AUTO_BUY_ENABLED and success:
                await self.bridge.send_opportunity(
                    gift,
                    analysis,
                    market="portals",
                    max_price_ton=round(gift.price * 1.02, 3),  # запас 2% на проскальзывание
                )
```

Почему после `success`: если Telegram не смог отправить уведомление,
значит с ботом/сетью что-то не так — покупать в этот момент рискованно.

---

## Правка 4 (необязательно, но правильно) — `main.py`, `shutdown()`

В метод `shutdown` добавь закрытие HTTP-сессии, чтобы не висели сокеты:

```python
        await self.bridge.close()
```

---

## Проверка, что всё связано

```powershell
# терминал 1
cd "C:\...\gift-arb\sniper"
node api-server.js

# терминал 2 — тест без реальных денег (DRY_RUN=true в .env)
cd "C:\...\gift-arb\arbitrage"
python test_bridge.py
```

Ожидаемый вывод: `Ответ снайпера: {'ok': True, 'status': 'dry_run', ...}`
и в терминале 1 — строка `BUY   ГОТОВО ... (DRY_RUN)`.
