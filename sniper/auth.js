/**
 * auth.js — вход в дашборд по паролю + подписанная cookie.
 *
 * Зачем пароль, если сервер и так слушает только 127.0.0.1:
 *   - на компьютере может работать другой пользователь или гость;
 *   - браузерное расширение / вредоносный скрипт в браузере может стучаться
 *     на localhost — пароль и SameSite=Strict это отсекают;
 *   - дашборд показывает ваши расходы и лоты, это не публичные данные.
 *
 * Пароль хранится только в .env (DASHBOARD_PASSWORD), в cookie уходит
 * не он, а HMAC-подписанная метка времени.
 */
const crypto = require('crypto');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 часов
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW_MS = 5 * 60 * 1000;

const attempts = new Map(); // ip -> { count, resetAt }

function hmac(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** Проверка пароля с защитой от перебора */
function checkPassword(ip, given, expected) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (rec && now < rec.resetAt && rec.count >= MAX_ATTEMPTS) {
    return { ok: false, retryAfter: Math.ceil((rec.resetAt - now) / 1000) };
  }

  const ok = expected.length > 0 && safeEqual(given, expected);
  if (ok) {
    attempts.delete(ip);
    return { ok: true };
  }

  const next = rec && now < rec.resetAt ? { count: rec.count + 1, resetAt: rec.resetAt } : { count: 1, resetAt: now + ATTEMPT_WINDOW_MS };
  attempts.set(ip, next);
  return { ok: false, left: Math.max(0, MAX_ATTEMPTS - next.count) };
}

/** Cookie-значение: "<exp>.<hmac>" */
function issueToken(secret) {
  const exp = String(Date.now() + SESSION_TTL_MS);
  return `${exp}.${hmac(secret, `dash:${exp}`)}`;
}

function verifyToken(secret, token) {
  if (!token || typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Date.now()) return false;
  return safeEqual(sig, hmac(secret, `dash:${exp}`));
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Middleware: пускает только с валидной cookie */
function requireSession(secret) {
  return (req, res, next) => {
    const token = parseCookies(req.headers.cookie || '').sid;
    if (!verifyToken(secret, token)) {
      return res.status(401).json({ ok: false, error: 'auth required' });
    }
    next();
  };
}

module.exports = { checkPassword, issueToken, verifyToken, parseCookies, requireSession, SESSION_TTL_MS };
