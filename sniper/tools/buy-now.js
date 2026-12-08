/**
 * tools/buy-now.js — отправить сигнал вручную, без арбитражника.
 *
 * Зачем: арбитражник сканирует только Portals, поэтому лотов MRKT он не видит.
 * Пока ты не дописал сканер MRKT, можно покупать по сигналу "с глаз":
 * увидел дешёвый лот в интерфейсе MRKT -> отправил команду снайперу.
 *
 * Пример:
 *   node tools/buy-now.js --market mrkt --nft-id 2dd43a95-7682-4bab-b3cd-3e2b107a8436 --price 4.2
 *   node tools/buy-now.js --market mrkt --nft-id <id> --price 4.2 --profit 25 --gift "Delicious Cake"
 *
 * Все предохранители (лимит на лот, дневной бюджет, dedupe) работают так же.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const crypto = require('crypto');

function arg(name, def = undefined) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

const market = String(arg('market', 'portals')).toLowerCase();
const nftId = arg('nft-id');
const price = Number(arg('price'));
const profit = Number(arg('profit', 25));
const gift = arg('gift', 'manual');

if (!nftId || !Number.isFinite(price) || price <= 0) {
  console.error('Использование: node tools/buy-now.js --market mrkt --nft-id <ID> --price <TON> [--profit 25] [--gift "Название"]');
  process.exit(1);
}

const secret = process.env.BRIDGE_SECRET;
const base = process.env.SNIPER_URL || 'http://127.0.0.1:8787';

const signal = {
  signal_id: crypto.randomUUID(),
  source: 'manual-cli',
  market,
  nft_id: nftId,
  gift_name: gift,
  model: gift,
  backdrop: '',
  price_ton: price,
  target_price_ton: Number((price * (1 + profit / 100)).toFixed(3)),
  profit_percent: profit,
  strategy: 'manual',
  confidence: 1,
  risk_score: 0,
};

const body = JSON.stringify(signal);
const ts = Math.floor(Date.now() / 1000);
const sig = crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');

(async () => {
  console.log(`→ ${market}: ${nftId} за ${price} TON`);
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
