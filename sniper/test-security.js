/**
 * test-security.js — проверяет, что защита реально работает.
 * Запускай при работающем api-server.js. Ожидаемо: все атаки отклонены.
 *
 *   node test-security.js
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const crypto = require('crypto');

const secret = process.env.BRIDGE_SECRET;
const base = process.env.SNIPER_URL || 'http://127.0.0.1:8787';

function makeSignal(over = {}) {
  return {
    signal_id: crypto.randomUUID(),
    market: 'portals',
    nft_id: crypto.randomUUID(),
    gift_name: 'Test Gift',
    price_ton: 1.5,
    target_price_ton: 2.2,
    profit_percent: 40,
    confidence: 0.9,
    risk_score: 0.1,
    ...over,
  };
}

async function post(signal, { token = secret, ts = Math.floor(Date.now() / 1000), sign = true } = {}) {
  const body = JSON.stringify(signal);
  const signature = sign
    ? crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')
    : 'a'.repeat(64);

  const res = await fetch(`${base}/buy`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-token': token,
      'x-timestamp': String(ts),
      'x-signature': signature,
    },
    body,
  });
  return { status: res.status, data: await res.json() };
}

const cases = [
  ['неверный токен', () => post(makeSignal(), { token: 'wrong-token' }), 401],
  ['неверная подпись', () => post(makeSignal(), { sign: false }), 401],
  ['старый timestamp (replay)', () => post(makeSignal(), { ts: Math.floor(Date.now() / 1000) - 600 }), 401],
  ['низкий профит', () => post(makeSignal({ profit_percent: 3 })), 422],
  ['цель ниже цены', () => post(makeSignal({ target_price_ton: 1.0 })), 422],
  ['слишком дорогой лот', () => post(makeSignal({ price_ton: 999, target_price_ton: 1300 })), 409],
  ['нет confidence', () => post(makeSignal({ confidence: undefined })), 422],
  ['нет risk_score', () => post(makeSignal({ risk_score: undefined })), 422],
  ['цена выше max_price_ton', () => post(makeSignal({ max_price_ton: 1.0 })), 422],
];

(async () => {
  let failed = 0;
  for (const [name, fn, expected] of cases) {
    const { status, data } = await fn();
    const ok = status === expected;
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(26)} HTTP ${status} (ожидался ${expected}) ${data.error || ''}`);
  }

  // повторный сигнал по тому же лоту -> 409 DUPLICATE
  const s = makeSignal();
  const first = await post(s);
  const second = await post(s);
  const dupOk = first.status === 200 && second.status === 409;
  if (!dupOk) failed++;
  console.log(`${dupOk ? 'PASS' : 'FAIL'}  повторная покупка лота     HTTP ${first.status} -> ${second.status} (ожидалось 200 -> 409)`);

  console.log(failed === 0 ? '\nВсе проверки пройдены.' : `\nПровалено проверок: ${failed}`);
  process.exit(failed === 0 ? 0 : 1);
})();
