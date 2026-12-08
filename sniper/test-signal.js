/**
 * test-signal.js — проверка связки без реальных денег.
 * Отправляет на локальный API подписанный "фейковый" сигнал.
 * Запускай при DRY_RUN=true в .env.
 *
 *   node test-signal.js
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const crypto = require('crypto');

const secret = process.env.BRIDGE_SECRET;
const base = process.env.SNIPER_URL || 'http://127.0.0.1:8787';

// маркет можно передать аргументом: node test-signal.js --market mrkt
const mIdx = process.argv.indexOf('--market');
const market = mIdx !== -1 && process.argv[mIdx + 1] ? process.argv[mIdx + 1] : 'portals';

const signal = {
  signal_id: crypto.randomUUID(),
  source: 'test-signal',
  market,
  nft_id: crypto.randomUUID(),
  gift_name: 'Delicious Cake',
  model: 'Delicious Cake',
  backdrop: 'Midnight Blue',
  price_ton: 4.2,
  target_price_ton: 5.6,
  profit_percent: 24.5,
  strategy: 'Premium backdrop',
  confidence: 0.85,
  risk_score: 0.2,
};

const body = JSON.stringify(signal);
const ts = Math.floor(Date.now() / 1000);
const sig = crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');

(async () => {
  console.log('→ POST', `${base}/buy`, signal.price_ton, 'TON');
  const res = await fetch(`${base}/buy`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-token': secret,
      'x-timestamp': String(ts),
      'x-signature': sig,
    },
    body,
  });
  console.log('← HTTP', res.status);
  console.log(JSON.stringify(await res.json(), null, 2));
})();
