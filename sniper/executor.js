/**
 * executor.js — слой, который РЕАЛЬНО покупает.
 *
 * Два типа маркетов:
 *
 * 1) PORTALS — реализован жёстко, по спецификации библиотеки aportalsmp:
 *      POST https://portal-market.com/api/nfts
 *      Authorization: <PORTALS_AUTH_TOKEN>
 *      { "nft_details": [ { "id": "<uuid>", "price": "1.85" } ] }
 *    Это площадка, которую сканирует арбитражник, поэтому она основная.
 *
 * 2) MRKT — реализован нативно по подтверждённому API (api.tgmrkt.io):
 *      POST https://api.tgmrkt.io/api/v1/gifts/buy
 *      authorization: <MRKT_AUTH_TOKEN>  + cookie access_token=<token>
 *      (токен — чистый UUID; префикс access_token= из DevTools отрезается)
 *      { "ids": ["<id>"], "prices": { "<id>": 1.85 } }
 *    Поле prices обязательно: оно есть в текущем фронтенде MRKT (app-shared.js,
 *    RELEASE_VERSION 54662), но отсутствует в старых пакетах mrkts/tgmrkts.
 *    Спецификация сверена по коду: github.com/boostNT/MRKT-API и пакеты
 *    mrkts 0.2.3 / tgmrkts 0.1.0 на PyPI. Цена в запросе НЕ передаётся —
 *    MRKT списывает текущую цену лота, поэтому перед покупкой снайпер
 *    отдельно сверяет цену через gifts/saling (см. mrktCheckPrice).
 *
 * 3) TONNEL / GETGEMS — универсальный адаптер по шаблону запроса.
 *    У этих маркетов нет открытой документации, поэтому эндпоинт не выдуман,
 *    а описывается файлом sniper/markets/<market>.json. Ты один раз ловишь
 *    реальный запрос покупки в DevTools (F12 -> Network), конвертируешь его
 *    через tools/from-curl.js и кладёшь в markets/. Дальше снайпер повторяет
 *    ровно этот запрос, подставляя id лота и цену.
 *
 * ВАЖНО про репозиторий alexopsec/telegram-gift-sniper: в нём НЕТ функции
 * покупки. utils/marketManager.js -> startMarketMonitoring() — заглушка,
 * которая только печатает строку в консоль.
 */

const fs = require('fs');
const path = require('path');
const log = require('./logger');

const PORTALS_API = 'https://portal-market.com/api/nfts';
const MARKETS_DIR = path.join(__dirname, 'markets');

const BROWSER_HEADERS = {
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Origin: 'https://portal-market.com',
  Referer: 'https://portal-market.com/',
  'Content-Type': 'application/json',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
};

// ===========================================================================
// PORTALS — проверенная реализация
// ===========================================================================

/**
 * Купить лот на Portals.
 * @param {object} p
 * @param {string} p.nftId      UUID лота
 * @param {number} p.priceTon   цена в TON (именно та, что была в сигнале)
 * @param {string} p.authToken  PORTALS_AUTH_TOKEN
 * @param {boolean} p.dryRun    true = ничего не отправляем
 * @returns {Promise<{ok:boolean, status:number|string, body:any}>}
 */
async function buyPortals({ nftId, priceTon, authToken, dryRun }) {
  if (dryRun) {
    log.warn(`[DRY_RUN] Купил бы лот ${nftId} на Portals за ${priceTon} TON (запрос НЕ отправлен)`);
    return { ok: true, status: 'dry_run', body: { simulated: true, market: 'portals' } };
  }

  if (!authToken) {
    return { ok: false, status: 'no_token', body: { error: 'PORTALS_AUTH_TOKEN не задан в .env' } };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000); // 15 c — дольше ждать бессмысленно

  try {
    const res = await fetch(PORTALS_API, {
      method: 'POST',
      headers: { ...BROWSER_HEADERS, Authorization: authToken },
      body: JSON.stringify({ nft_details: [{ id: nftId, price: String(priceTon) }] }),
      signal: controller.signal,
    });

    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 500) };
    }

    if (!res.ok) {
      log.error(`Portals отклонил покупку ${nftId}: HTTP ${res.status}`, body);
      return { ok: false, status: res.status, body };
    }

    log.buy(`Portals подтвердил покупку ${nftId} за ${priceTon} TON`, body);
    return { ok: true, status: res.status, body };
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'timeout 15s' : e.message;
    log.error(`Сеть/ошибка при покупке ${nftId} на Portals: ${msg}`);
    return { ok: false, status: 'network_error', body: { error: msg } };
  } finally {
    clearTimeout(timer);
  }
}

// ===========================================================================
// MRKT — проверенная реализация (api.tgmrkt.io)
// ===========================================================================

const MRKT_API = 'https://api.tgmrkt.io/api/v1';

// DevTools часто копирует строку `set-cookie: access_token=<uuid>` целиком.
// API в этом случае считает запрос гостевым. Нормализуем оба вида.
function mrktCleanToken(token) {
  return String(token || '')
    .trim()
    .replace(/^(?:\"|')|(?:\"|')$/g, '')
    .replace(/^(?:access_token=|Bearer\s+|token=)/i, '')
    .trim();
}

function mrktHeaders(rawToken) {
  const token = mrktCleanToken(rawToken);
  return {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'ru,en;q=0.9,en-GB;q=0.8',
    'content-type': 'application/json',
    // без origin/referer MRKT отвечает 403 — это проверено на живом API
    origin: 'https://cdn.tgmrkt.io',
    referer: 'https://cdn.tgmrkt.io/',
    'user-agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36 Edg/137.0.0.0',
    authorization: `Bearer ${token}`,
    cookie: `access_token=${token}`,
  };
}

/** Цена лота MRKT: в API это нанотоны, большие числа переводим в TON. */
function mrktPriceTon(lot) {
  // salePrice — поле из текущего фронтенда MRKT (app-shared.js, RF 54662)
  for (const key of ['salePrice', 'price', 'priceNanoTONs', 'price_nano', 'nanoTONs', 'priceTon']) {
    const raw = lot?.[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) continue;
    return n > 1e6 ? n / 1e9 : n;
  }
  return null;
}

async function mrktRequest(pathname, { token, body, timeoutMs = 12000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${MRKT_API}/${pathname}`, {
      method: body ? 'POST' : 'GET',
      headers: mrktHeaders(token),
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 400) };
    }
    return { ok: res.ok, status: res.status, body: parsed };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Сверить цену лота прямо перед покупкой.
 *
 * Зачем: gifts/buy не принимает цену — MRKT спишет ту, что стоит в лоте сейчас.
 * Между сигналом и покупкой продавец может поднять цену, и без проверки
 * снайпер купит дороже, чем разрешено лимитом.
 */
async function mrktCheckPrice({ token, signal }) {
  // Текущий фронтенд MRKT сверяет цену через /gifts/saling/by-ids —
  // это точнее, чем искать лот по названию коллекции и номеру.
  const res = await mrktRequest('gifts/saling/by-ids', {
    token,
    body: { ids: [String(signal.nft_id)] },
    timeoutMs: 8000,
  });
  if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };

  const list = res.body?.gifts || res.body?.items || res.body?.data || [];
  const lot = Array.isArray(list)
    ? list.find((g) => String(g.id ?? g.giftId ?? g.gift_id) === String(signal.nft_id))
    : null;
  if (!lot) return { ok: false, reason: 'лот не найден (уже продан?)' };

  const price = mrktPriceTon(lot);
  if (price === null) return { ok: false, reason: 'цена в ответе не разобрана' };

  return { ok: true, price };
}

/**
 * Купить лот на MRKT.
 *
 * @param {object} p
 * @param {object} p.signal    сигнал от радара
 * @param {string} p.token     MRKT_AUTH_TOKEN
 * @param {boolean} p.dryRun   true = ничего не отправляем
 * @param {string} p.priceCheck 'strict' | 'warn' | 'off'
 */
async function buyMrkt({ signal, token, dryRun, priceCheck = 'warn' }) {
  if (!token && !dryRun) {
    return {
      ok: false,
      status: 'no_token',
      body: { error: 'MRKT_AUTH_TOKEN не задан в .env — см. MRKT.md' },
    };
  }

  const cap = Number(signal.max_price_ton || signal.price_ton);

  // В DRY_RUN токен не нужен: по возможности проверяем цену, но ничего не покупаем.
  // Так весь конвейер можно прогнать до получения настоящего токена.
  if (dryRun) {
    if (token && priceCheck !== 'off') {
      try {
        const check = await mrktCheckPrice({ token, signal });
        if (check.ok) {
          log.info(`[DRY_RUN] цена MRKT подтверждена: ${check.price} TON`);
          if (check.price > cap + 1e-9) {
            log.warn(
              `[DRY_RUN] цена ${check.price} TON выше лимита ${cap} TON — в реальном режиме покупка была бы отменена`
            );
          }
        } else {
          log.warn(`[DRY_RUN] цену проверить не удалось: ${check.reason}`);
        }
      } catch (e) {
        log.warn(`[DRY_RUN] проверка цены пропущена: ${e.message}`);
      }
    }
    log.warn(`[DRY_RUN] Купил бы лот ${signal.nft_id} на MRKT за ${signal.price_ton} TON (запрос НЕ отправлен)`);
    return { ok: true, status: 'dry_run', body: { simulated: true, market: 'mrkt' } };
  }

  if (priceCheck !== 'off') {
    try {
      const check = await mrktCheckPrice({ token, signal });

      if (check.ok) {
        if (check.price > cap + 1e-9) {
          log.warn(
            `MRKT: лот ${signal.nft_id} стоит ${check.price} TON, лимит ${cap} TON — покупка отменена`
          );
          return {
            ok: false,
            status: 'price_changed',
            body: { error: 'цена выросла выше max_price_ton', price: check.price, cap },
          };
        }
        log.info(`MRKT: цена подтверждена ${check.price} TON (лимит ${cap} TON)`);
      } else if (priceCheck === 'strict') {
        log.error(`MRKT: цену проверить не удалось (${check.reason}) — strict, отмена`);
        return { ok: false, status: 'price_unverified', body: { error: check.reason } };
      } else {
        log.warn(`MRKT: цену проверить не удалось (${check.reason}) — покупаю по сигналу`);
      }
    } catch (e) {
      const msg = e.name === 'AbortError' ? 'timeout 8s' : e.message;
      if (priceCheck === 'strict') {
        log.error(`MRKT: проверка цены упала (${msg}) — strict, отмена`);
        return { ok: false, status: 'price_unverified', body: { error: msg } };
      }
      log.warn(`MRKT: проверка цены упала (${msg}) — покупаю по сигналу`);
    }
  }

  try {
    // ВАЖНО: текущий фронтенд MRKT шлёт не только ids, но и prices:
    //   POST /gifts/buy  { ids: ["id"], prices: { "id": 1.85 } }
    // Старый контракт из mrkts/tgmrkts ({ids: [...]}) уже неполный.
    const id = String(signal.nft_id);
    const res = await mrktRequest('gifts/buy', {
      token,
      body: { ids: [id], prices: { [id]: Number(signal.price_ton) } },
    });

    if (res.status === 429) {
      return { ok: false, status: 'rate_limited', body: res.body };
    }
    if (!res.ok) {
      log.error(`MRKT отклонил покупку ${signal.nft_id}: HTTP ${res.status}`, res.body);
      return { ok: false, status: res.status, body: res.body };
    }

    log.buy(`MRKT подтвердил покупку ${signal.nft_id} за ${signal.price_ton} TON`, res.body);
    return { ok: true, status: res.status, body: res.body };
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'timeout 12s' : e.message;
    log.error(`MRKT: сеть/ошибка при покупке ${signal.nft_id}: ${msg}`);
    return { ok: false, status: 'network_error', body: { error: msg } };
  }
}

// ===========================================================================
// УНИВЕРСАЛЬНЫЙ АДАПТЕР (TONNEL, GETGEMS)
// ===========================================================================

function loadTemplate(market) {
  const file = path.join(MARKETS_DIR, `${market}.json`);
  if (!fs.existsSync(file)) return { error: `нет файла markets/${market}.json` };
  try {
    return { template: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return { error: `markets/${market}.json не парсится: ${e.message}` };
  }
}

/** Подстановка {{переменных}} в строку */
function render(str, vars) {
  return String(str).replace(/\{\{(\w+)\}\}/g, (_m, key) => (vars[key] === undefined ? '' : vars[key]));
}

/** Приводим цену к нужным единицам: TON, нанотоны, звёзды и т.п. */
function scalePrice(price, multiplier) {
  const m = Number(multiplier);
  const v = Number(price) * (Number.isFinite(m) && m > 0 ? m : 1);
  return Number(v.toFixed(9));
}

/**
 * Покупка по шаблону из markets/<market>.json
 *
 * Структура файла:
 * {
 *   "enabled": true,
 *   "method": "POST",
 *   "url": "https://.../api/buy",
 *   "headers": { "authorization": "{{token}}", "content-type": "application/json" },
 *   "body": "{\"nft_id\":\"{{nft_id}}\",\"price\":\"{{price}}\"}",
 *   "price_multiplier": 1,
 *   "success_status": [200, 201, 204]
 * }
 */
async function buyViaTemplate(signal, cfg, market) {
  const { template, error } = loadTemplate(market);
  if (error) {
    log.error(`${market}: ${error}`);
    return {
      ok: false,
      status: 'not_configured',
      body: {
        error: `${error}. Смотри INSTALL.md, раздел "MRKT" — нужно один раз поймать запрос покупки в DevTools.`,
      },
    };
  }

  if (template.enabled !== true) {
    return {
      ok: false,
      status: 'disabled',
      body: { error: `markets/${market}.json отключён (enabled: false). Включи, когда проверишь запрос.` },
    };
  }

  const price = scalePrice(signal.price_ton, template.price_multiplier);
  const vars = {
    nft_id: signal.nft_id,
    price,
    gift_name: signal.gift_name || '',
    model: signal.model || '',
    backdrop: signal.backdrop || '',
    number: signal.number ?? '',
    signal_id: signal.signal_id || '',
    token: cfg.marketTokens?.[market] || '',
  };

  const url = render(template.url || '', vars);
  const headers = {};
  for (const [k, v] of Object.entries(template.headers || {})) headers[k] = render(v, vars);

  let bodyText = template.body ? render(template.body, vars) : undefined;
  const isJson = Object.values(headers).some((v) => String(v).includes('json'));
  if (isJson && bodyText) {
    try {
      JSON.parse(bodyText);
    } catch {
      return {
        ok: false,
        status: 'bad_template',
        body: { error: `markets/${market}.json: тело запроса не валидный JSON после подстановки`, body: bodyText },
      };
    }
  }

  if (!/^https?:\/\//i.test(url) || url.includes('example.invalid')) {
    return {
      ok: false,
      status: 'not_configured',
      body: { error: `markets/${market}.json: не задан реальный url (сейчас: ${url || 'пусто'})` },
    };
  }

  if (cfg.dryRun) {
    log.warn(`[DRY_RUN] Купил бы лот ${signal.nft_id} на ${market} за ${price} (${template.method || 'POST'} ${url})`);
    return { ok: true, status: 'dry_run', body: { simulated: true, market, url, body: bodyText } };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(template.timeout_ms) || 15000);

  try {
    const res = await fetch(url, {
      method: (template.method || 'POST').toUpperCase(),
      headers,
      body: bodyText,
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 500) };
    }

    const okStatuses = template.success_status || [200, 201, 204];
    if (!okStatuses.includes(res.status)) {
      log.error(`${market} отклонил покупку ${signal.nft_id}: HTTP ${res.status}`, parsed);
      return { ok: false, status: res.status, body: parsed };
    }

    log.buy(`${market} подтвердил покупку ${signal.nft_id} за ${price}`, parsed);
    return { ok: true, status: res.status, body: parsed };
  } catch (e) {
    const msg = e.name === 'AbortError' ? 'timeout' : e.message;
    log.error(`${market}: сеть/ошибка при покупке ${signal.nft_id}: ${msg}`);
    return { ok: false, status: 'network_error', body: { error: msg } };
  } finally {
    clearTimeout(timer);
  }
}

// ===========================================================================
// ДИСПЕТЧЕР
// ===========================================================================

async function execute(signal, cfg) {
  const market = String(signal.market || 'portals').toLowerCase();

  switch (market) {
    case 'portals':
    case 'portal':
      return buyPortals({
        nftId: signal.nft_id,
        priceTon: signal.price_ton,
        authToken: cfg.portalsAuthToken,
        dryRun: cfg.dryRun,
      });

    case 'mrkt':
      return buyMrkt({
        signal,
        token: cfg.marketTokens?.mrkt || '',
        dryRun: cfg.dryRun,
        priceCheck: cfg.mrktPriceCheck || 'warn',
      });

    case 'tonnel':
    case 'getgems':
      return buyViaTemplate(signal, cfg, market);

    default:
      return { ok: false, status: 'bad_market', body: { error: `неизвестный маркет: ${market}` } };
  }
}

/** Состояние маркетов: что настроено, что включено — для /health и панели */
function marketStatus(cfg = {}) {
  const out = {};

  // MRKT больше не шаблон: покупка идёт нативным запросом
  out.mrkt = {
    native: true,
    enabled: true,
    configured: Boolean(cfg.marketTokens && cfg.marketTokens.mrkt),
  };

  if (!fs.existsSync(MARKETS_DIR)) return out;
  for (const f of fs.readdirSync(MARKETS_DIR).filter((x) => x.endsWith('.json'))) {
    const name = f.replace(/\.json$/, '');
    if (name === 'mrkt') continue; // markets/mrkt.json устарел, см. MRKT.md
    try {
      const t = JSON.parse(fs.readFileSync(path.join(MARKETS_DIR, f), 'utf8'));
      out[name] = {
        enabled: t.enabled === true,
        configured: !String(t.url || '').includes('example.invalid'),
      };
    } catch {
      out[name] = { enabled: false, configured: false, error: 'parse error' };
    }
  }
  return out;
}

module.exports = { execute, buyPortals, buyMrkt, buyViaTemplate, marketStatus };
