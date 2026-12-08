/**
 * stats.js — журнал событий и агрегаты для дашборда.
 *
 * Каждый сигнал = одна запись: что пришло, чем закончилось, сколько заняло.
 * Пишется в data/events-YYYY-MM-DD.jsonl (по строке на событие), последние
 * 500 держим в памяти, чтобы дашборд не читал файл на каждый запрос.
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const MAX_MEMORY = 500;

let events = []; // новые в конце
let loadedDay = null;

function dayKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fileFor(day) {
  return path.join(DATA_DIR, `events-${day}.jsonl`);
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

/** Загрузить сегодняшние события при старте (чтобы статистика не обнулялась) */
function load() {
  ensureDir();
  const day = dayKey();
  loadedDay = day;
  events = [];
  const file = fileFor(day);
  if (!fs.existsSync(file)) return;
  try {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    for (const line of lines.slice(-MAX_MEMORY)) {
      try {
        events.push(JSON.parse(line));
      } catch {
        /* битая строка — пропускаем */
      }
    }
  } catch {
    /* файл занят — не критично */
  }
}

/** Добавить событие */
function record(ev) {
  const day = dayKey();
  if (day !== loadedDay) load(); // наступил новый день — начинаем с чистого листа

  const event = {
    ts: Date.now(),
    nft_id: ev.nft_id || '',
    market: ev.market || 'portals',
    gift: ev.gift || '',
    price: Number(ev.price) || 0,
    target: Number(ev.target) || 0,
    net: Number(ev.net) || 0,
    profit: Number(ev.profit) || 0,
    confidence: Number(ev.confidence) || 0,
    outcome: ev.outcome || 'unknown', // bought | dry_run | rejected | failed
    code: ev.code || '',
    reason: ev.reason || '',
    ms: Number(ev.ms) || 0,
  };

  events.push(event);
  if (events.length > MAX_MEMORY) events = events.slice(-MAX_MEMORY);

  ensureDir();
  fs.appendFile(fileFor(day), JSON.stringify(event) + '\n', () => {});
  return event;
}

/** Последние события, новые первыми */
function recent(limit = 100) {
  return events.slice(-limit).reverse();
}

function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
}

/** Агрегаты за сегодня */
function summary(guardSnapshot, cfg) {
  const bought = events.filter((e) => e.outcome === 'bought');
  const dry = events.filter((e) => e.outcome === 'dry_run');
  const rejected = events.filter((e) => e.outcome === 'rejected');
  const failed = events.filter((e) => e.outcome === 'failed');
  const filled = [...bought, ...dry]; // «сделки» в широком смысле

  const reasons = {};
  for (const e of [...rejected, ...failed]) {
    const key = e.code || 'UNKNOWN';
    reasons[key] = (reasons[key] || 0) + 1;
  }

  const byMarket = {};
  for (const e of events) {
    const m = (byMarket[e.market] = byMarket[e.market] || { signals: 0, bought: 0, rejected: 0 });
    m.signals++;
    if (e.outcome === 'bought' || e.outcome === 'dry_run') m.bought++;
    if (e.outcome === 'rejected') m.rejected++;
  }

  // график: сколько сделок по часам (0..23)
  const hours = Array.from({ length: 24 }, () => 0);
  for (const e of filled) {
    const h = new Date(e.ts).getHours();
    hours[h]++;
  }

  const spend = bought.reduce((s, e) => s + e.price, 0);
  const drySpend = dry.reduce((s, e) => s + e.price, 0);
  // profit_ton из анализатора — уже за вычетом комиссии 5%.
  // Если его нет, считаем по цели, но тоже с поправкой на комиссию.
  const netOf = (e) => (e.net > 0 ? e.net : Math.max(0, (e.target - e.price) * 0.95));
  const projected = filled.reduce((s, e) => s + netOf(e), 0);

  return {
    totals: {
      signals: events.length,
      bought: bought.length,
      dryRun: dry.length,
      rejected: rejected.length,
      failed: failed.length,
      successRate: events.length ? Math.round((filled.length / events.length) * 100) : 0,
    },
    money: {
      spendTon: Number(spend.toFixed(3)),
      simulatedSpendTon: Number(drySpend.toFixed(3)),
      budgetTon: cfg.dailyBudgetTon,
      budgetLeft: Number(Math.max(0, cfg.dailyBudgetTon - spend).toFixed(3)),
      avgPrice: Number(mean(filled.map((e) => e.price)).toFixed(3)),
      projectedProfitTon: Number(projected.toFixed(3)),
    },
    quality: {
      avgRoi: Number(mean(filled.map((e) => e.profit)).toFixed(1)),
      avgConfidence: Number(mean(filled.map((e) => e.confidence)).toFixed(2)),
      avgMs: Math.round(mean(events.map((e) => e.ms))),
    },
    reasons,
    byMarket,
    hours,
    guard: guardSnapshot,
    lastTs: events.length ? events[events.length - 1].ts : 0,
  };
}

module.exports = { load, record, recent, summary, dayKey };
