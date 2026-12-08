/**
 * bots.js — супервизор процессов: запуск, остановка и статус ботов из панели.
 *
 * Зачем: раньше боты поднимались только двойным кликом по start-all.bat, то есть
 * с компьютера. Теперь тот же API-сервер (который отдаёт панель) умеет запускать
 * и гасить дочерние процессы, поэтому кнопки работают и с телефона.
 *
 * Управлять можно ТОЛЬКО процессами из списка DEFS ниже. Произвольную команду
 * через панель выполнить нельзя — это важно, потому что панель доступна по сети.
 *
 * Сам снайпер (этот процесс) в списке есть, но помечен self: его нельзя погасить
 * из его же панели — иначе пропадёт интерфейс, которым ты гасишь.
 */
'use strict';

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LOG_DIR = path.join(ROOT, 'logs', 'bots');
const MAX_LINES = 120;

const DEFS = [
  {
    id: 'radar',
    title: 'Радар',
    desc: 'Python · сканирует Portals, шлёт сигналы снайперу',
    cwd: path.join(ROOT, 'arbitrage'),
    // первый вариант — обычный python из PATH, второй — лаунчер py для Windows
    commands: [
      ['python', ['-u', 'main.py']],
      ['py', ['-3', '-u', 'main.py']],
    ],
    env: { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
  },
  {
    id: 'mrkt',
    title: 'Радар MRKT',
    desc: 'Python · ищет андеркаты на api.tgmrkt.io',
    cwd: path.join(ROOT, 'arbitrage'),
    commands: [
      ['python', ['-u', 'mrkt_scanner.py']],
      ['py', ['-3', '-u', 'mrkt_scanner.py']],
    ],
    env: { PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8' },
  },
  {
    id: 'sniper',
    title: 'Снайпер',
    desc: 'Node.js · этот процесс: API + панель',
    self: true,
  },
];

const states = new Map();

function st(id) {
  if (!states.has(id)) {
    states.set(id, {
      child: null,
      running: false,
      pid: null,
      startedAt: null,
      endedAt: null,
      exitCode: null,
      errorFrom: 0,
      lines: [],
      partial: '',
      stream: null,
    });
  }
  return states.get(id);
}

function streamFor(id) {
  const s = st(id);
  if (!s.stream) {
    try {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      s.stream = fs.createWriteStream(path.join(LOG_DIR, id + '.log'), { flags: 'a' });
      s.stream.on('error', () => { s.stream = null; });
    } catch {
      s.stream = null;
    }
  }
  return s.stream;
}

function push(id, s, line) {
  const clean = String(line).replace(/\u0000/g, '').slice(0, 2000);
  s.lines.push(clean);
  if (s.lines.length > MAX_LINES) s.lines.splice(0, s.lines.length - MAX_LINES);
  const stream = streamFor(id);
  if (stream) stream.write(clean + '\n');
}

function takeChunk(id, s, chunk) {
  s.partial += chunk.toString('utf8');
  const parts = s.partial.split(/\r?\n/);
  s.partial = parts.pop();
  for (const line of parts) if (line.trim() !== '') push(id, s, line);
}

/** last error line — чтобы панель прямо в карточке говорила, почему бот не работает */
function failureReason(s) {
  if (s.running) return '';
  const marker = /(ERROR|Traceback|ModuleNotFoundError|ImportError|FATAL|Exception|не удалось|ошибка)/i;
  const line = s.lines.slice(s.errorFrom || 0).reverse().find((l) => marker.test(l));
  if (line) return String(line).trim().slice(0, 400);
  if (s.exitCode != null && s.exitCode !== 0) return `процесс завершился с кодом ${s.exitCode}`;
  return '';
}

function statusOf(def) {
  const s = st(def.id);

  if (def.self) {
    return {
      id: def.id,
      title: def.title,
      desc: def.desc,
      self: true,
      running: true,
      pid: process.pid,
      uptimeSec: Math.round(process.uptime()),
      startedAt: Date.now() - Math.round(process.uptime() * 1000),
      exitCode: null,
      reason: '',
      log: s.lines.slice(-12),
    };
  }

  return {
    id: def.id,
    title: def.title,
    desc: def.desc,
    self: false,
    running: s.running,
    pid: s.pid,
    uptimeSec: s.running && s.startedAt ? Math.round((Date.now() - s.startedAt) / 1000) : 0,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    exitCode: s.exitCode,
    reason: failureReason(s),
    log: s.lines.slice(-12),
  };
}

function list() {
  return DEFS.map(statusOf);
}

function spawnTry(def, s, i) {
  const [cmd, args] = def.commands[i];
  const child = spawn(cmd, args, {
    cwd: def.cwd,
    env: { ...process.env, ...(def.env || {}) },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let started = false;

  child.on('spawn', () => {
    started = true;
    s.child = child;
    s.running = true;
    s.pid = child.pid;
    s.startedAt = Date.now();
    s.endedAt = null;
    s.exitCode = null;
    s.errorFrom = s.lines.length;
    s.partial = '';
    push(def.id, s, `[панель] запущен: ${cmd} ${args.join(' ')} (pid ${child.pid})`);
  });

  child.on('error', (err) => {
    if (!started && err.code === 'ENOENT' && i + 1 < def.commands.length) {
      push(def.id, s, `[панель] «${cmd}» не найден, пробую «${def.commands[i + 1][0]}»`);
      spawnTry(def, s, i + 1);
      return;
    }
    s.running = false;
    s.child = null;
    s.exitCode = -1;
    s.endedAt = Date.now();
    push(def.id, s, `[панель] не удалось запустить: ${err.message}`);
  });

  child.stdout.on('data', (buf) => takeChunk(def.id, s, buf));
  child.stderr.on('data', (buf) => takeChunk(def.id, s, buf));

  child.on('exit', (code, signal) => {
    if (s.pid !== child.pid) return; // процесс уже заменён новым
    s.running = false;
    s.child = null;
    s.exitCode = code;
    s.endedAt = Date.now();
    push(def.id, s, `[панель] процесс завершился, код ${code}${signal ? ' (' + signal + ')' : ''}`);
  });
}

function start(id) {
  const def = DEFS.find((d) => d.id === id);
  if (!def) return { ok: false, error: 'неизвестный бот: ' + id };
  if (def.self) return { ok: false, error: 'процессом панели управляет окно SNIPER-API' };

  const s = st(id);
  if (s.running) return { ok: false, error: 'уже запущен' };
  if (!fs.existsSync(def.cwd)) return { ok: false, error: 'нет папки ' + def.cwd };

  spawnTry(def, s, 0);
  return { ok: true, bot: statusOf(def) };
}

function waitExit(s, cb, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const tick = () => {
    if (!s.running) return cb();
    if (Date.now() > deadline) return cb();
    setTimeout(tick, 150);
  };
  tick();
}

function stop(id) {
  const def = DEFS.find((d) => d.id === id);
  if (!def) return Promise.resolve({ ok: false, error: 'неизвестный бот: ' + id });
  if (def.self) return Promise.resolve({ ok: false, error: 'процессом панели управляет окно SNIPER-API' });

  const s = st(id);
  if (!s.running || !s.pid) return Promise.resolve({ ok: false, error: 'не запущен' });

  const pid = s.pid;
  push(id, s, '[панель] останавливаю процесс');

  return new Promise((resolve) => {
    const finish = () => resolve({ ok: true, bot: statusOf(def) });

    if (process.platform === 'win32') {
      // /T — вместе с дочерними, /F — без диалогов. Иначе python иногда остаётся жить.
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], () => {
        waitExit(s, finish, 4000);
      });
    } else {
      try { process.kill(pid, 'SIGTERM'); } catch { /* уже умер */ }
      waitExit(s, finish, 4000);
    }
  });
}

async function restart(id) {
  const stopped = await stop(id);
  if (!stopped.ok && !/не запущен/.test(stopped.error || '')) return stopped;
  await new Promise((r) => setTimeout(r, 700));
  return start(id);
}

async function stopAll() {
  for (const def of DEFS) {
    if (def.self) continue;
    const s = st(def.id);
    if (s.running) await stop(def.id);
  }
}

/** Поднять всех не-self ботов при старте панели (для PaaS/автозапуска). */
function autostart() {
  const results = [];
  for (const def of DEFS) {
    if (def.self) continue;
    const s = st(def.id);
    if (s.running) {
      results.push({ ok: false, id: def.id, error: 'уже запущен' });
      continue;
    }
    const res = start(def.id);
    if (!res.ok) res.id = def.id;
    results.push(res);
  }
  return results;
}

module.exports = { list, start, stop, restart, stopAll, autostart, ids: DEFS.map((d) => d.id) };
