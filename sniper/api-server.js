/**
 * api-server.js — локальный HTTP-API снайпера + веб-панель.
 *
 * Слушает ТОЛЬКО 127.0.0.1 (localhost). Из интернета до него достучаться нельзя
 * физически, даже если отключить токен — это первый и главный рубеж защиты.
 *
 * Эндпоинты API:
 *   GET  /health        — жив ли сервер, какие площадки настроены
 *   GET  /stats         — расходы и покупки (для curl/скриптов)
 *   POST /buy           — принять сигнал от арбитражника и купить
 *
 * Веб-панель (пароль из DASHBOARD_PASSWORD):
 *   GET  /dashboard     — сам интерфейс
 *   POST /login         — вход, ставит подписанную cookie на 12 ч
 *   POST /logout        — выход
 *   GET  /api/overview  — всё для панели одним запросом (включая статус ботов)
 *   POST /api/control   — пауза / продолжение покупок
 *   GET  /api/bots      — список ботов и их состояние
 *   POST /api/bots/action — start / stop / restart бота (только из списка bots.js)
 *   GET  /manifest.json, /icon.svg — чтобы панель ставилась на телефон как приложение
 *
 * Слушает SNIPER_HOST (по умолчанию 127.0.0.1). Для доступа с телефона —
 * IP из Tailscale, см. REMOTE.md.
 *
 * Запуск:  node api-server.js
 */
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const express = require('express');
const crypto = require('crypto');
const log = require('./logger');
const { Guard } = require('./guard');
const executor = require('./executor');
const stats = require('./stats');
const auth = require('./auth');
const bots = require('./bots');

// ---------------------------------------------------------------------------
// 1. Конфигурация из .env
// ---------------------------------------------------------------------------
const num = (v, d) => (v === undefined || v === '' || isNaN(Number(v)) ? d : Number(v));

const cfg = {
  // PaaS (Uppcoder и подобные) обычно пробрасывают PORT. Локально остаётся 8787.
  port: num(process.env.SNIPER_PORT || process.env.PORT, 8787),
  // Интерфейс, на котором слушаем. По умолчанию только localhost.
  // Чтобы открыть панель с телефона, поставь здесь IP из Tailscale (100.x.y.z),
  // а не 0.0.0.0 — так сервер останется невидимым для всей остальной сети.
  host: (process.env.SNIPER_HOST || '127.0.0.1').trim(),
  secret: process.env.BRIDGE_SECRET || '',
  dryRun: String(process.env.DRY_RUN || 'true').toLowerCase() !== 'false',
  maxPricePerTx: num(process.env.MAX_PRICE_PER_TX, 5),
  dailyBudgetTon: num(process.env.DAILY_BUDGET_TON, 50),
  maxBuysPerHour: num(process.env.MAX_BUYS_PER_HOUR, 10),
  minSecondsBetweenBuys: num(process.env.MIN_SECONDS_BETWEEN_BUYS, 8),
  dedupeTtlMinutes: num(process.env.DEDUPE_TTL_MINUTES, 180),
  minProfitPercent: num(process.env.MIN_PROFIT_PERCENT, 20),
  // MRKT живет около 6-7 TON за лот, а спред внутри коллекции обычно 1-3%.
  // Общий порог 20% от Portals для него неприменим — отдельные лимиты ниже.
  mrktMinProfitPercent: num(process.env.MRKT_MIN_PROFIT_PERCENT, 3),
  mrktMaxPricePerTx: num(process.env.MRKT_MAX_PRICE_PER_TX, 10),
  minConfidence: num(process.env.MIN_CONFIDENCE, 0.7),
  maxRiskScore: num(process.env.MAX_RISK_SCORE, 0.5),
  portalsAuthToken: process.env.PORTALS_AUTH_TOKEN || '',
  // пароль для веб-панели; пустой = панель выключена
  dashboardPassword: process.env.DASHBOARD_PASSWORD || '',
  // сверять цену лота MRKT прямо перед покупкой: strict | warn | off
  // (gifts/buy не принимает цену — MRKT спишет текущую, поэтому проверка нужна)
  mrktPriceCheck: String(process.env.MRKT_PRICE_CHECK || 'warn').toLowerCase(),
  // токены для маркетов, работающих по шаблону markets/<market>.json
  marketTokens: {
    mrkt: process.env.MRKT_AUTH_TOKEN || '',
    tonnel: process.env.TONNEL_AUTH_TOKEN || '',
    getgems: process.env.GETGEMS_AUTH_TOKEN || '',
  },
};

const ALLOWED_MARKETS = ['portals', 'portal', 'mrkt', 'tonnel', 'getgems'];

if (!cfg.secret || cfg.secret.includes('change_me')) {
  console.error('\n[FATAL] BRIDGE_SECRET не задан в .env — отказываюсь запускаться.');
  console.error('        Сгенерируй: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n');
  process.exit(1);
}

const guard = new Guard(cfg);
stats.load(); // подхватываем события за сегодня, чтобы панель не начиналась с нуля

// SNIPER_HOST принимаем только в виде IP: опечатка вроде "0.0.0.0." или имени
// хоста не должна молча открывать сервер наружу.
if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(cfg.host)) {
  console.error(`\n[FATAL] SNIPER_HOST="${cfg.host}" — нужен IP-адрес, например 127.0.0.1 или 100.x.y.z (Tailscale).`);
  process.exit(1);
}
const allowPublicBind = String(process.env.ALLOW_PUBLIC_BIND || '').toLowerCase() === 'true';
if (cfg.host === '0.0.0.0') {
  // Исключение только для контейнеров PaaS: там без 0.0.0.0 платформа не видит сервис.
  // Дома по-прежнему используем 127.0.0.1 или Tailscale-IP (REMOTE.md).
  if (!allowPublicBind) {
    console.error('\n[FATAL] SNIPER_HOST=0.0.0.0 запрещён: панель окажется в локальной сети целиком.');
    console.error('        Нужен доступ с телефона — используй IP Tailscale. См. REMOTE.md.');
    console.error('        Для контейнера PaaS явно задай ALLOW_PUBLIC_BIND=true и DASHBOARD_PASSWORD.\n');
    process.exit(1);
  }
  if (!cfg.dashboardPassword) {
    console.error('\n[FATAL] SNIPER_HOST=0.0.0.0 требует DASHBOARD_PASSWORD.\n');
    process.exit(1);
  }
  log.warn('PaaS-режим: слушаем 0.0.0.0, доступ закрыт паролем DASHBOARD_PASSWORD.');
}

// ---------------------------------------------------------------------------
// 2. Проверка подлинности запроса
// ---------------------------------------------------------------------------
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** HMAC-SHA256(secret, `${timestamp}.${rawBody}`) — защита от подделки и replay */
function verifySignature(rawBody, ts, sig) {
  if (!ts || !sig || !/^[a-f0-9]{64}$/i.test(sig)) return false;

  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(Number(ts)) || Math.abs(now - Number(ts)) > 120) {
    return false; // подпись старше 2 минут — считаем попыткой replay
  }

  const expected = crypto
    .createHmac('sha256', cfg.secret)
    .update(`${ts}.${rawBody}`)
    .digest('hex');

  return safeEqual(sig.toLowerCase(), expected);
}

// ---------------------------------------------------------------------------
// 3. Валидация сигнала
// ---------------------------------------------------------------------------
function validateSignal(s) {
  const errors = [];

  if (!s || typeof s !== 'object') return ['тело запроса не объект'];

  const market = String(s.market || 'portals').toLowerCase();
  if (!ALLOWED_MARKETS.includes(market)) {
    errors.push(`market "${market}" не поддерживается (разрешены: ${ALLOWED_MARKETS.join(', ')})`);
  }

  if (typeof s.nft_id !== 'string' || s.nft_id.length < 8) errors.push('nft_id обязателен');
  if (!(Number(s.price_ton) > 0)) errors.push('price_ton должен быть > 0');
  if (!(Number(s.target_price_ton) > 0)) errors.push('target_price_ton должен быть > 0');

  const minProfit = market === 'mrkt' ? cfg.mrktMinProfitPercent : cfg.minProfitPercent;
  const profit = Number(s.profit_percent);
  if (!Number.isFinite(profit)) errors.push('profit_percent обязателен');
  else if (profit < minProfit) errors.push(`profit ${profit}% < порога ${minProfit}%`);

  // ВАЖНО: Number(undefined) = NaN, а NaN < 0.7 === false.
  // Без явной проверки отсутствующий confidence/risk_score проходил бы валидацию.
  const confidence = Number(s.confidence);
  if (!Number.isFinite(confidence)) errors.push('confidence обязателен');
  else if (confidence < cfg.minConfidence) errors.push(`confidence ${confidence} < ${cfg.minConfidence}`);

  const risk = Number(s.risk_score);
  if (!Number.isFinite(risk)) errors.push('risk_score обязателен');
  else if (risk > cfg.maxRiskScore) errors.push(`risk ${risk} > ${cfg.maxRiskScore}`);

  // защита от битого сигнала: цель должна быть выше цены входа
  if (Number(s.target_price_ton) <= Number(s.price_ton)) {
    errors.push('target_price_ton должен быть больше price_ton');
  }

  // верхняя граница цены от отправителя: покупать дороже нельзя
  if (s.max_price_ton !== undefined) {
    const cap = Number(s.max_price_ton);
    if (!Number.isFinite(cap) || cap <= 0) errors.push('max_price_ton должен быть > 0');
    else if (Number(s.price_ton) > cap + 1e-9) {
      errors.push(`price_ton ${s.price_ton} выше разрешённого max_price_ton ${cap}`);
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// 4. Express
// ---------------------------------------------------------------------------
const app = express();

// rawBody нужен для проверки подписи, поэтому сохраняем буфер
app.use(
  express.json({
    limit: '32kb',
    verify: (req, _res, buf) => {
      req.rawBody = buf.toString('utf8');
    },
  })
);

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    dryRun: cfg.dryRun,
    uptime: Math.round(process.uptime()),
    markets: { portals: { configured: !!cfg.portalsAuthToken }, ...executor.marketStatus(cfg) },
  });
});

app.get('/stats', (_req, res) => {
  res.json({ ok: true, dryRun: cfg.dryRun, ...guard.snapshot() });
});

// ---- POST /buy -------------------------------------------------------------
app.post('/buy', async (req, res) => {
  const ip = req.socket.remoteAddress;
  const raw = req.rawBody || '';
  const startedAt = Date.now();

  // 4.1 токен
  if (!safeEqual(req.get('x-api-token') || '', cfg.secret)) {
    log.warn(`401 неверный токен, ip=${ip}`);
    return res.status(401).json({ ok: false, error: 'bad token' });
  }

  // 4.2 подпись
  if (!verifySignature(raw, req.get('x-timestamp'), req.get('x-signature'))) {
    log.warn(`401 неверная подпись, ip=${ip}`);
    return res.status(401).json({ ok: false, error: 'bad signature' });
  }

  // 4.3 структура
  const errors = validateSignal(req.body);
  if (errors.length) {
    log.warn('422 сигнал отклонён', { errors, signal: req.body });
    stats.record({
      ...req.body,
      gift: req.body?.gift_name,
      price: req.body?.price_ton,
      target: req.body?.target_price_ton,
      profit: req.body?.profit_percent,
      confidence: req.body?.confidence,
      outcome: 'rejected',
      code: 'VALIDATION',
      reason: errors.join('; '),
      ms: Date.now() - startedAt,
    });
    return res.status(422).json({ ok: false, error: 'validation failed', details: errors });
  }

  const signal = req.body;
  const base = {
    nft_id: signal.nft_id,
    market: String(signal.market || 'portals').toLowerCase(),
    gift: signal.gift_name,
    price: signal.price_ton,
    target: signal.target_price_ton,
    net: signal.profit_ton,
    profit: signal.profit_percent,
    confidence: signal.confidence,
  };
  log.info(`Сигнал: ${signal.gift_name || '?'} ${signal.nft_id} @ ${signal.price_ton} TON, ROI ${signal.profit_percent}%`);

  // 4.4 «стоп-кран» из панели
  if (guard.isPaused()) {
    log.warn('Отклонено: покупки на паузе (кнопка в панели)');
    stats.record({ ...base, outcome: 'rejected', code: 'PAUSED', reason: 'покупки на паузе', ms: Date.now() - startedAt });
    return res.status(423).json({ ok: false, error: 'PAUSED', reason: 'покупки на паузе' });
  }

  // 4.5 предохранители (лимиты, dedupe)
  const check = guard.precheck(signal);
  if (!check.ok) {
    log.warn(`Отклонено предохранителем [${check.code}]: ${check.reason}`);
    stats.record({ ...base, outcome: 'rejected', code: check.code, reason: check.reason, ms: Date.now() - startedAt });
    return res.status(409).json({ ok: false, error: check.code, reason: check.reason });
  }

  // 4.6 покупка
  const result = await executor.execute(signal, cfg);
  // dry_run помечаем отдельно: лот запоминаем (dedupe), но бюджет не тратим
  const commitKind = result.status === 'dry_run' ? 'dry_run' : result.ok ? 'bought' : 'failed';
  guard.commit(signal, commitKind);

  if (result.ok) {
    log.buy(`ГОТОВО ${signal.nft_id} за ${signal.price_ton} TON${cfg.dryRun ? ' (DRY_RUN)' : ''}`);
    stats.record({ ...base, outcome: cfg.dryRun ? 'dry_run' : 'bought', ms: Date.now() - startedAt });
    return res.json({
      ok: true,
      status: cfg.dryRun ? 'dry_run' : 'bought',
      nft_id: signal.nft_id,
      price_ton: signal.price_ton,
      market: signal.market || 'portals',
    });
  }

  // 409 для price_changed: это не сбой сети, ретраить бессмысленно —
  // мост на 409 сигнал больше не повторяет
  const httpStatus =
    result.status === 'network_error' ? 504 : result.status === 'price_changed' ? 409 : 502;
  stats.record({
    ...base,
    outcome: 'failed',
    code: String(result.status),
    reason: result.body?.error || 'purchase failed',
    ms: Date.now() - startedAt,
  });
  return res.status(httpStatus).json({
    ok: false,
    status: result.status,
    nft_id: signal.nft_id,
    error: result.body?.error || 'purchase failed',
    raw: result.body,
  });
});

// ---------------------------------------------------------------------------
// ВЕБ-ПАНЕЛЬ
// ---------------------------------------------------------------------------
const DASHBOARD_FILE = path.join(__dirname, 'dashboard.html');
const needSession = auth.requireSession(cfg.secret);

// Иконка и манифест: без них телефон не предложит «Добавить на экран Домашнего
// экрана», а именно так панель превращается в приложение на телефоне.
const ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">' +
  '<rect width="512" height="512" rx="112" fill="#2563eb"/>' +
  '<path d="M150 178h212v40H150zm0 58h212v40H150zm0 58h130v40H150z" fill="#fff"/>' +
  '</svg>';

app.get('/icon.svg', (_req, res) => res.type('image/svg+xml').send(ICON_SVG));

app.get('/manifest.json', (_req, res) => {
  res.json({
    name: 'Gift Arb — панель',
    short_name: 'Gift Arb',
    description: 'Запуск ботов и статистика сделок',
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: '#0f1218',
    theme_color: '#2563eb',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
  });
});

app.get('/', (_req, res) => res.redirect('/dashboard'));

app.get('/dashboard', (_req, res) => {
  if (!cfg.dashboardPassword) {
    return res
      .status(503)
      .type('html')
      .send(
        '<body style="font:14px system-ui;padding:40px;max-width:640px;margin:auto">' +
          '<h2>Панель выключена</h2>' +
          '<p>Добавь в <code>.env</code> строку <code>DASHBOARD_PASSWORD=свой_пароль</code> ' +
          'и перезапусти сервер.</p></body>'
      );
  }
  res.type('html').send(fs.readFileSync(DASHBOARD_FILE, 'utf8'));
});

app.post('/login', (req, res) => {
  if (!cfg.dashboardPassword) return res.status(503).json({ ok: false, error: 'dashboard disabled' });

  const ip = req.socket.remoteAddress || 'local';
  const check = auth.checkPassword(ip, String(req.body?.password || ''), cfg.dashboardPassword);
  if (!check.ok) {
    log.warn(`Панель: неудачный вход, ip=${ip}`);
    if (check.retryAfter) return res.status(429).json({ ok: false, error: 'too many attempts', retryAfter: check.retryAfter });
    return res.status(401).json({ ok: false, error: 'wrong password', left: check.left });
  }

  res.cookie('sid', auth.issueToken(cfg.secret), {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    maxAge: auth.SESSION_TTL_MS,
  });
  log.info(`Панель: успешный вход, ip=${ip}`);
  res.json({ ok: true });
});

app.post('/logout', (_req, res) => {
  res.clearCookie('sid', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/overview', needSession, (_req, res) => {
  res.json({
    mode: { dryRun: cfg.dryRun, paused: guard.isPaused(), uptime: Math.round(process.uptime()) },
    limits: {
      maxPricePerTx: cfg.maxPricePerTx,
      dailyBudgetTon: cfg.dailyBudgetTon,
      maxBuysPerHour: cfg.maxBuysPerHour,
      minSecondsBetweenBuys: cfg.minSecondsBetweenBuys,
      dedupeTtlMinutes: cfg.dedupeTtlMinutes,
      minProfitPercent: cfg.minProfitPercent,
      mrktMinProfitPercent: cfg.mrktMinProfitPercent,
      mrktMaxPricePerTx: cfg.mrktMaxPricePerTx,
      minConfidence: cfg.minConfidence,
      maxRiskScore: cfg.maxRiskScore,
    },
    markets: { portals: { configured: !!cfg.portalsAuthToken }, ...executor.marketStatus(cfg) },
    bots: bots.list(),
    ...stats.summary(guard.snapshot(), cfg),
    recent: stats.recent(80),
  });
});

// ---------------------------------------------------------------------------
// Управление ботами (кнопки в панели)
// ---------------------------------------------------------------------------
app.get('/api/bots', needSession, (_req, res) => {
  res.json({ ok: true, bots: bots.list() });
});

app.post('/api/bots/action', needSession, async (req, res) => {
  if (req.get('x-csrf') !== '1') return res.status(400).json({ ok: false, error: 'csrf header required' });

  const id = String(req.body?.id || '');
  const action = String(req.body?.action || '');
  if (!bots.ids.includes(id)) return res.status(400).json({ ok: false, error: 'unknown bot' });
  if (!['start', 'stop', 'restart'].includes(action)) {
    return res.status(400).json({ ok: false, error: 'unknown action' });
  }

  log.info(`Панель: ${action} → ${id}`);
  let result;
  if (action === 'start') result = bots.start(id);
  else if (action === 'stop') result = await bots.stop(id);
  else result = await bots.restart(id);

  if (!result.ok) return res.status(409).json({ ok: false, error: result.error, bots: bots.list() });
  res.json({ ok: true, bots: bots.list() });
});

app.post('/api/control', needSession, (req, res) => {
  // требуем кастомный заголовок: cross-site форма его поставить не может
  if (req.get('x-csrf') !== '1') return res.status(400).json({ ok: false, error: 'csrf header required' });

  const action = String(req.body?.action || '');
  if (action === 'pause') {
    guard.setPaused(true);
    log.warn('Панель: покупки поставлены на паузу');
    return res.json({ ok: true, paused: true });
  }
  if (action === 'resume') {
    guard.setPaused(false);
    log.info('Панель: покупки возобновлены');
    return res.json({ ok: true, paused: false });
  }
  return res.status(400).json({ ok: false, error: 'unknown action' });
});

app.use((err, _req, res, _next) => {
  log.error('Необработанная ошибка Express', { message: err.message });
  res.status(500).json({ ok: false, error: 'internal error' });
});

// ---------------------------------------------------------------------------
// 5. Старт
// ---------------------------------------------------------------------------
const server = app.listen(cfg.port, cfg.host, () => {
  log.info(`API снайпера слушает http://${cfg.host}:${cfg.port}`);
  if (cfg.host !== '127.0.0.1') {
    log.warn(`Сервер открыт на ${cfg.host} — панель доступна с других устройств. Нужен пароль DASHBOARD_PASSWORD.`);
  }
  log.info(
    cfg.dashboardPassword
      ? `Панель: http://${cfg.host}:${cfg.port}/dashboard  (пароль из DASHBOARD_PASSWORD)`
      : 'Панель выключена: добавь DASHBOARD_PASSWORD в .env'
  );
  log.info(`Режим: ${cfg.dryRun ? 'DRY_RUN (покупки НЕ совершаются)' : '*** РЕАЛЬНЫЕ ПОКУПКИ ***'}`);
  log.info(
    `Лимиты: ${cfg.maxPricePerTx} TON/лот, ${cfg.dailyBudgetTon} TON/день, ${cfg.maxBuysPerHour} покупок/час`
  );
  if (!cfg.dryRun && !cfg.portalsAuthToken) {
    log.warn('PORTALS_AUTH_TOKEN пуст — реальные покупки будут падать с ошибкой no_token');
  }
  if (String(process.env.AUTOSTART_BOTS || '').toLowerCase() === 'true') {
    const results = bots.autostart();
    for (const r of results) {
      log.info(
        r.ok
          ? `Автозапуск бота ${r.bot.id}: pid ${r.bot.pid}`
          : `Автозапуск бота ${r.id || '?'} не удался: ${r.error}`
      );
    }
  }
});

function shutdown(sig) {
  log.info(`Получен ${sig}, останавливаюсь...`);
  server.close(() => process.exit(0));
  // Гасим только те процессы, которые подняла панель. Радар, запущенный
  // отдельным окном через start-all.bat, не тронем — им управляет своё окно.
  bots.stopAll().catch(() => {}).finally(() => setTimeout(() => process.exit(0), 300));
  setTimeout(() => process.exit(0), 5000);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
