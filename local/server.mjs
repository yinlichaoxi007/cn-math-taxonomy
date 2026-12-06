#!/usr/bin/env node
/* 本地自托管入口：同一端口静态站点 + /api。
 * API 直接复用 api/worker.js（与线上 Worker 同一套路由和校验），只替换两处：
 *   - D1 → 本机 SQLite 文件（默认 var/local.db）
 *   - 发信 → 写 local_mail 表并在终端打印验证码；网页 /mailbox.html 可查
 * 监听 127.0.0.1，仅本机使用。服务配置见 local/config.json；登录模式 authMode 优先读它，缺省读根目录 config.json。 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { exec } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CONFIG_PATH = path.join(HERE, 'config.json');

function die(message) {
  console.error(message);
  process.exit(1);
}

let config;
try {
  config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (e) {
  die('读取 config.json 失败：' + e.message);
}
const serverCfg = config.server || config;
let publicConfig = {};
try {
  publicConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
} catch (e) { /* 没有公开配置就按默认邮箱模式 */ }
const AUTH_MODE = String(serverCfg.authMode || publicConfig.authMode || 'email').toLowerCase();
if (AUTH_MODE !== 'email' && AUTH_MODE !== 'username') die('authMode 只能是 email 或 username。');
const HOST = serverCfg.host || '127.0.0.1';
const PORT = Number(serverCfg.port) || 8787;
const SITE_ROOT = path.resolve(ROOT, serverCfg.siteRoot || '.');
const DB_FILE = path.resolve(ROOT, serverCfg.dbFile || 'var/local.db');
const OTP_PEPPER = String(serverCfg.otpPepper || 'cnm-local-pepper');
const allowedOrigins = new Set(serverCfg.allowedOrigins || []);
allowedOrigins.add(`http://${HOST}:${PORT}`);
allowedOrigins.add(`http://localhost:${PORT}`);
allowedOrigins.add(`http://127.0.0.1:${PORT}`);

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec(fs.readFileSync(path.join(ROOT, 'api', 'schema.sql'), 'utf8'));
db.exec(`
  CREATE TABLE IF NOT EXISTS local_mail (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT    NOT NULL,
    subject    TEXT    NOT NULL,
    text       TEXT    NOT NULL,
    code       TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_local_mail_email ON local_mail (email, id);
`);

/* D1 的 prepare/bind/first/all/run 外壳，底层是 node:sqlite。字段名与 Worker 的用法一致。 */
class D1Statement {
  constructor(sql, params) {
    this.sql = sql;
    this.params = params || [];
  }
  bind(...params) { return new D1Statement(this.sql, params); }
  async first() {
    const row = db.prepare(this.sql).get(...this.params);
    return row === undefined ? null : Object.assign({}, row);
  }
  async all() {
    const rows = db.prepare(this.sql).all(...this.params);
    return { results: rows.map((r) => Object.assign({}, r)) };
  }
  async run() {
    const r = db.prepare(this.sql).run(...this.params);
    return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
}
const d1 = { prepare: (sql) => new D1Statement(sql) };

/* 发信：不连外网。验证码邮件写库并打印；/api/mailbox 读取最近邮件。 */
function localSendMail(to, subject, text) {
  const code = (/\b(\d{6})\b/.exec(text) || [])[1] || null;
  db.prepare('INSERT INTO local_mail (email, subject, text, code, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(String(to), String(subject), String(text), code, Date.now());
  console.log('\n[本地邮件] ' + to + ' | ' + subject + (code ? ' | 验证码 ' + code : ''));
  if (!code) console.log(String(text).slice(0, 200));
  return { dryRun: true, via: 'local' };
}

const { createHandler } = await import(pathToFileURL(path.join(ROOT, 'api', 'worker.js')).href);
const handler = createHandler({ sendMail: localSendMail, now: () => Date.now() });
const env = {
  DB: d1,
  AUTH_MODE,
  ALLOWED_ORIGINS: Array.from(allowedOrigins).join(','),
  OTP_PEPPER,
  MAIL_DRY_RUN: '0'
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf'
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 3 * 1024 * 1024) {
        reject(new Error('body_too_large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function mailbox(url, res) {
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 200);
  const email = (url.searchParams.get('email') || '').trim().toLowerCase();
  const rows = email
    ? db.prepare('SELECT id, email, subject, text, code, created_at FROM local_mail WHERE email = ? ORDER BY id DESC LIMIT ?').all(email, limit)
    : db.prepare('SELECT id, email, subject, text, code, created_at FROM local_mail ORDER BY id DESC LIMIT ?').all(limit);
  sendJson(res, 200, { mails: rows });
}

async function apiRequest(req, res, url) {
  if (url.pathname === '/api/mailbox') return mailbox(url, res);

  const apiPath = url.pathname.slice(4) || '/';
  const headers = new Headers();
  Object.keys(req.headers).forEach((key) => {
    const value = req.headers[key];
    if (value === undefined) return;
    if (Array.isArray(value)) value.forEach((v) => headers.append(key, v));
    else headers.set(key, value);
  });
  headers.set('CF-Connecting-IP', req.socket.remoteAddress || '127.0.0.1');

  const hasBody = !['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET');
  const body = hasBody ? await readBody(req) : null;
  const request = new Request(`http://${HOST}:${PORT}${apiPath}${url.search}`, {
    method: req.method,
    headers,
    body
  });
  const response = await handler(request, env);
  const outHeaders = {};
  response.headers.forEach((value, key) => { outHeaders[key] = value; });
  res.writeHead(response.status, outHeaders);
  res.end(Buffer.from(await response.arrayBuffer()));
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('method not allowed');
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (e) {
    res.writeHead(400); res.end('bad path'); return;
  }
  if (pathname.endsWith('/')) pathname += 'index.html';
  const blocked = pathname === '/var' || pathname.startsWith('/var/') ||
    pathname === '/local' || pathname.startsWith('/local/') ||
    pathname === '/.git' || pathname.startsWith('/.git/') ||
    pathname === '/node_modules' || pathname.startsWith('/node_modules/');
  if (blocked) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  let filePath;
  if (pathname === '/mailbox.html' || pathname === '/config.json') {
    /* 信箱页和公开配置在主仓根目录，dist 里没有；单独放行。 */
    filePath = path.join(ROOT, pathname.slice(1));
  } else {
    filePath = path.resolve(SITE_ROOT, '.' + pathname);
    const rootPrefix = (SITE_ROOT.endsWith(path.sep) ? SITE_ROOT : SITE_ROOT + path.sep).toLowerCase();
    if (filePath !== SITE_ROOT && !filePath.toLowerCase().startsWith(rootPrefix)) {
      res.writeHead(403); res.end('forbidden'); return;
    }
  }

  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (e) {
    /* 兼容 /kp/<id> 这类无后缀的干净 URL：失败时再试同名 .html。 */
    const alt = filePath + '.html';
    try {
      stat = await fs.promises.stat(alt);
      filePath = alt;
    } catch (e2) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404');
      return;
    }
  }
  if (stat.isDirectory()) {
    if (!url.pathname.endsWith('/')) {
      res.writeHead(301, { Location: url.pathname + '/' + url.search });
      res.end();
      return;
    }
    filePath = path.join(filePath, 'index.html');
    try { stat = await fs.promises.stat(filePath); } catch (e) { res.writeHead(404); res.end('404'); return; }
  }

  const ext = path.extname(filePath).toLowerCase();
  const isConfig = pathname === '/config.json';
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': isConfig ? 'no-store' : 'no-cache',
    'Content-Length': stat.size
  });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await apiRequest(req, res, url);
    return await serveStatic(req, res, url);
  } catch (e) {
    console.error('request failed: ' + (e && e.message));
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'local_server_error', message: String(e && e.message || e) }));
    } else {
      res.end();
    }
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') die(`端口 ${PORT} 已被占用，改 config.json 的 server.port 或先停掉旧进程。`);
  die('启动失败：' + e.message);
});

server.listen(PORT, HOST, () => {
  console.log('本地版：http://' + HOST + ':' + PORT + '/');
  console.log('登录模式：' + (AUTH_MODE === 'username' ? '用户名（本地，仅用于区分档案）' : '邮箱验证码'));
  console.log('本地验证码信箱：http://' + HOST + ':' + PORT + '/mailbox.html');
  console.log('数据库文件：' + DB_FILE);
  console.log('按 Ctrl+C 停止。');
  if (serverCfg.autoOpenBrowser !== false && !process.argv.includes('--no-open')) {
    const target = `http://${HOST}:${PORT}/`;
    if (process.platform === 'win32') exec(`start "" "${target}"`);
    else if (process.platform === 'darwin') exec(`open "${target}"`);
    else exec(`xdg-open "${target}"`);
  }
});

process.on('SIGINT', () => {
  try { db.close(); } catch (e) { /* ignore */ }
  process.exit(0);
});
