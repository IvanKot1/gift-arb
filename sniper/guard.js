/**
 * guard.js — "предохранители" снайпера.
 * Здесь живут все ограничения, которые не дают боту потратить лишнего:
 *   - максимум за одну покупку
 *   - дневной бюджет
 *   - не больше N покупок в час
 *   - пауза между покупками
 *   - защита от повторной покупки того же лота (dedupe)
 *
 * Состояние хранится в state.json рядом с этим файлом, чтобы лимиты
 * не сбрасывались при перезапуске.
 */
const fs = require('fs');
const path = require('path');

const STATE_PATH = path.join(__dirname, 'state.json');

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (s.date !== today()) {
      // новый день — обнуляем счётчик расходов, историю покупок оставляем для dedupe
      s.date = today();
      s.spentTon = 0;
      s.buyTimes = [];
    }
    if (typeof s.paused !== 'boolean') s.paused = false; // «стоп-кран» из дашборда
    return s;
  } catch {
    return { date: today(), spentTon: 0, buyTimes: [], seen: {}, paused: false };
  }
}

function saveState(s) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(s, null, 2));
}

class Guard {
  constructor(cfg) {
    this.cfg = cfg; // см. loadConfig() в api-server.js
  }

  /** Проверка ДО покупки. Возвращает { ok: true } либо { ok: false, reason, code } */
  precheck(signal) {
    const s = loadState();
    const now = Date.now();
    const price = Number(signal.price_ton);

    // 1. Цена за один лот. У MRKT свой потолок: его лоты стоят ~6-7 TON,
    // тогда как общий лимит Portals настроен на 5 TON.
    const isMrkt = String(signal.market || '').toLowerCase() === 'mrkt';
    const maxPrice = isMrkt
      ? Number(this.cfg.mrktMaxPricePerTx || this.cfg.maxPricePerTx)
      : this.cfg.maxPricePerTx;
    if (price > maxPrice) {
      return { ok: false, code: 'PRICE_TOO_HIGH', reason: `цена ${price} TON > лимита ${maxPrice} TON` };
    }

    // 2. Дневной бюджет
    if (s.spentTon + price > this.cfg.dailyBudgetTon) {
      return {
        ok: false,
        code: 'DAILY_BUDGET',
        reason: `дневной лимит: потрачено ${s.spentTon.toFixed(2)} + ${price} > ${this.cfg.dailyBudgetTon} TON`,
      };
    }

    // 3. Частота покупок
    const hourAgo = now - 3600 * 1000;
    const lastHour = (s.buyTimes || []).filter((t) => t > hourAgo);
    if (lastHour.length >= this.cfg.maxBuysPerHour) {
      return { ok: false, code: 'HOURLY_LIMIT', reason: `уже ${lastHour.length} покупок за последний час` };
    }

    // 4. Пауза между покупками
    const last = (s.buyTimes || []).slice(-1)[0] || 0;
    const wait = this.cfg.minSecondsBetweenBuys * 1000 - (now - last);
    if (wait > 0) {
      return { ok: false, code: 'COOLDOWN', reason: `подожди ещё ${Math.ceil(wait / 1000)} c` };
    }

    // 5. Повторная покупка того же лота
    const seenTs = s.seen?.[signal.nft_id];
    if (seenTs && now - seenTs < this.cfg.dedupeTtlMinutes * 60 * 1000) {
      return { ok: false, code: 'DUPLICATE', reason: `лот ${signal.nft_id} уже обрабатывался` };
    }

    return { ok: true, state: s };
  }

  /** Фиксируем результат. Вызывать после попытки покупки. */
  commit(signal, result) {
    const s = loadState();
    const now = Date.now();

    s.seen = s.seen || {};
    s.seen[signal.nft_id] = now;

    if (result === 'bought') {
      s.spentTon = Number((s.spentTon + Number(signal.price_ton)).toFixed(4));
      s.buyTimes = [...(s.buyTimes || []), now].slice(-200);
    }

    // чистим старые записи dedupe, чтобы файл не рос бесконечно
    const ttl = this.cfg.dedupeTtlMinutes * 60 * 1000;
    for (const [id, ts] of Object.entries(s.seen)) {
      if (now - ts > ttl * 4) delete s.seen[id];
    }

    saveState(s);
    return s;
  }

  snapshot() {
    const s = loadState();
    return {
      date: s.date,
      spentTon: s.spentTon,
      dailyBudgetTon: this.cfg.dailyBudgetTon,
      buysLastHour: (s.buyTimes || []).filter((t) => t > Date.now() - 3600 * 1000).length,
      maxBuysPerHour: this.cfg.maxBuysPerHour,
      trackedLots: Object.keys(s.seen || {}).length,
      paused: s.paused === true,
    };
  }

  /** «Стоп-кран»: пауза покупок без остановки сервера */
  isPaused() {
    return loadState().paused === true;
  }

  setPaused(value) {
    const s = loadState();
    s.paused = value === true;
    saveState(s);
    return s.paused;
  }
}

module.exports = { Guard };
