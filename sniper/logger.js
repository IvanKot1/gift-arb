/**
 * logger.js — простой логгер: пишет в консоль и в файл logs/app-YYYY-MM-DD.log
 * Никаких зависимостей, чтобы не тянуть лишние пакеты.
 */
const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

function stamp() {
  return new Date().toISOString().replace('T', ' ').replace('Z', '');
}

function write(level, msg, extra) {
  const line =
    `[${stamp()}] ${level.toUpperCase().padEnd(5)} ${msg}` +
    (extra ? ' ' + JSON.stringify(extra) : '');
  console.log(line);
  const file = path.join(LOG_DIR, `app-${new Date().toISOString().slice(0, 10)}.log`);
  fs.appendFile(file, line + '\n', () => {});
}

module.exports = {
  info: (m, e) => write('info', m, e),
  warn: (m, e) => write('warn', m, e),
  error: (m, e) => write('error', m, e),
  buy: (m, e) => write('buy', m, e),
};
