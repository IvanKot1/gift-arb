/**
 * tools/from-curl.js — превращает cURL-команду в шаблон markets/<market>.json
 *
 * Как пользоваться:
 *   1. F12 -> Network -> сделай покупку руками -> правый клик по запросу
 *      -> Copy -> Copy as cURL (bash)
 *   2. В папке sniper:
 *        node tools/from-curl.js "ВСТАВИТЬ_CURL" --market mrkt
 *      или положи cURL в файл и передай путь:
 *        node tools/from-curl.js curl.txt --market mrkt
 *
 * Скрипт сам заменит UUID лота на {{nft_id}}, поле цены на {{price}},
 * а длинный токен в заголовке — на {{token}}.
 * Файл создаётся с "enabled": false — включишь вручную после проверки.
 */
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const marketFlag = args.indexOf('--market');
const market = marketFlag !== -1 && args[marketFlag + 1] ? args[marketFlag + 1] : 'mrkt';
const rawArg = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--market')[0];

let raw = rawArg || '';
if (raw && fs.existsSync(raw)) raw = fs.readFileSync(raw, 'utf8');
if (!raw) {
  console.error('Использование: node tools/from-curl.js "curl ..." --market mrkt');
  process.exit(1);
}

// нормализуем переносы строк Windows и экранирование cmd
raw = raw.replace(/\^\r?\n/g, ' ').replace(/\\\r?\n/g, ' ').replace(/\r?\n/g, ' ').trim();

// --- разбор токенов с учётом кавычек ---------------------------------------
function tokenize(s) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i];
      else cur += ch;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const tokens = tokenize(raw);
const cmd = tokens[0];
if (!/^curl(\.exe)?$/i.test(cmd)) {
  console.error('Это не похоже на cURL. Нужна команда, начинающаяся с curl.');
  process.exit(1);
}

let method = null;
let url = '';
const headers = {};
let body = null;

for (let i = 1; i < tokens.length; i++) {
  const t = tokens[i];
  if (t === '-X' || t === '--request') method = (tokens[++i] || '').toUpperCase();
  else if (t === '-H' || t === '--header') {
    const h = tokens[++i] || '';
    const idx = h.indexOf(':');
    if (idx > 0) headers[h.slice(0, idx).trim().toLowerCase()] = h.slice(idx + 1).trim();
  } else if (t === '--data-raw' || t === '--data' || t === '--data-binary' || t === '-d') {
    body = tokens[++i] || '';
  } else if (t === '--compressed' || t === '-s' || t === '-i' || t === '-k' || t === '--insecure') {
    // игнорируем
  } else if (t === '-b' || t === '--cookie') {
    headers['cookie'] = tokens[++i] || '';
  } else if (!t.startsWith('-') && !url && /^https?:\/\//i.test(t)) {
    url = t;
  }
}

if (!url) {
  console.error('Не нашёл URL в cURL.');
  process.exit(1);
}
if (!method) method = body ? 'POST' : 'GET';

// --- замена переменных ------------------------------------------------------
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const PRICE_KEYS = /^(price|price_ton|amount|value|cost|sum)$/i;

let bodyOut = body;
const warnings = [];

if (body) {
  try {
    const obj = JSON.parse(body);
    const walk = (node) => {
      if (Array.isArray(node)) return node.map(walk);
      if (node && typeof node === 'object') {
        const copy = {};
        for (const [k, v] of Object.entries(node)) {
          if (PRICE_KEYS.test(k) && (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v)))) {
            copy[k] = '{{price}}';
            warnings.push(`поле "${k}" заменено на "{{price}}" (стало строкой — если API ждёт число, убери кавычки)`);
          } else if (typeof v === 'string' && UUID_RE.test(v)) {
            UUID_RE.lastIndex = 0;
            copy[k] = '{{nft_id}}';
          } else {
            copy[k] = walk(v);
          }
        }
        return copy;
      }
      return node;
    };
    bodyOut = JSON.stringify(walk(obj));
  } catch {
    bodyOut = body.replace(UUID_RE, '{{nft_id}}');
    warnings.push('тело не JSON — заменил только UUID лота');
  }
}

for (const [k, v] of Object.entries(headers)) {
  if (UUID_RE.test(v)) {
    headers[k] = '{{nft_id}}';
  }
  UUID_RE.lastIndex = 0;
  if (/^(authorization|auth|x-auth-token|x-api-key|token)$/i.test(k) || (v.length > 25 && !/mozilla|application|text\/|gzip|en-us/i.test(v))) {
    headers[k] = '{{token}}';
    warnings.push(`заголовок "${k}" заменён на {{token}} — положи его значение в .env как MRKT_AUTH_TOKEN`);
  }
}

const template = {
  _comment: 'Создано tools/from-curl.js. Проверь глазами, затем поставь enabled: true.',
  enabled: false,
  method,
  url: url.replace(UUID_RE, '{{nft_id}}'),
  headers,
  body: bodyOut || undefined,
  price_multiplier: 1,
  success_status: [200, 201, 204],
  timeout_ms: 15000,
};

const outDir = path.join(__dirname, '..', 'markets');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `${market}.json`);
fs.writeFileSync(outFile, JSON.stringify(template, null, 2), 'utf8');

console.log(`\nГотово: markets/${market}.json\n`);
if (warnings.length) {
  console.log('Что проверить руками:');
  [...new Set(warnings)].forEach((w) => console.log('  - ' + w));
  console.log('');
}
console.log('Дальше:');
console.log('  1. открой markets/' + market + '.json и сверь url/headers/body с реальным запросом;');
console.log('  2. если API ждёт цену в нанотонах — поставь "price_multiplier": 1000000000;');
console.log('  3. значение токена из .env должно быть в MRKT_AUTH_TOKEN;');
console.log('  4. поставь "enabled": true;');
console.log('  5. проверь при DRY_RUN=true:  node test-signal.js --market ' + market);
