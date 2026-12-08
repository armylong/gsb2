/**
 * 霜桥气象站 · 发布/缓存/断线实验室服务器（零依赖，Node >= 18）
 *
 * 路由总览:
 *   GET  /                       302 -> /station/
 *   GET  /station/               正规通道外壳：按 state.stationPublished 返回 releases/vX/index.html
 *   GET  /station/sw.js          正规通道 Service Worker（作用域 /station/）
 *   GET  /station/releases/vX/*   正规通道版本化不可变包（v1/v2 永久保留，长缓存）
 *   GET  /legacy/                朴素通道外壳：按 state.legacyPublished 返回 pkg/vX/index.html
 *   GET  /legacy/pkg/vX/*        朴素通道包：仅当前发布版本可取；旧版本模拟「新包发布后被清理」-> 404
 *   GET  /control/               实验室控制台页面
 *   GET  /reports/*              时间线生成的报告与截图
 *   GET  /api/health             健康检查
 *   GET  /api/state              当前版本/网络状态
 *   GET  /api/release            正规通道发布指针 + 各版本包清单（页面轮询）
 *   GET  /api/legacy             朴素通道发布指针
 *   GET  /api/trace?limit=N      请求/控制事件轨迹（内存环形 + .lab/requests.jsonl）
 *   POST /control/publish        {channel:'station'|'legacy', version:'v1'|'v2'}
 *   POST /control/net            {online:boolean}
 *   POST /control/reset          全部回到 v1 / 在线 / 清空轨迹
 *   POST /control/clear-trace
 *
 * 断线模拟: state.network==='offline' 时，对「发布链路」路径直接销毁 socket
 * （浏览器表现为连接被重置）；控制面 /control 与 /api/state、/api/trace 始终可用，
 * 这样控制台在断线期间仍能操作。Chrome 时间线脚本另外使用 CDP 真·离线。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_ROOT = path.join(REPO_ROOT, 'web');
const RUNTIME_DIR = path.join(REPO_ROOT, '.lab');
const TRACE_FILE = path.join(RUNTIME_DIR, 'requests.jsonl');
const REPORT_DIR = path.join(REPO_ROOT, 'reports');
const PORT = Number(process.env.LAB_PORT || 8787);
const HOST = process.env.LAB_HOST || '127.0.0.1';

fs.mkdirSync(RUNTIME_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

/** 实验室可变状态（重置即回到初始） */
const state = {
  stationPublished: 'v1',
  legacyPublished: 'v1',
  network: 'online', // 'online' | 'offline'
  startedAt: Date.now(),
};

/** 轨迹环形缓冲（同时追加 JSONL） */
const trace = [];
const TRACE_MAX = 2000;
let traceSeq = 0;

function pushTrace(rec) {
  rec.id = ++traceSeq;
  rec.t = rec.t || Date.now();
  trace.push(rec);
  if (trace.length > TRACE_MAX) trace.splice(0, trace.length - TRACE_MAX);
  return rec;
}

function persistTrace(rec) {
  try {
    fs.appendFileSync(TRACE_FILE, JSON.stringify(rec) + '\n');
  } catch {
    /* 轨迹落盘失败不影响服务 */
  }
}

/** 控制事件 / 立即终止的事件：入环形缓冲并立刻落盘 */
function appendTrace(rec) {
  const r = pushTrace(rec);
  persistTrace(r);
  return r;
}

/** 普通 HTTP 请求：先入环，响应结束拿到最终状态码/耗时后再落盘 */
function recordRequestStart(rec) {
  return pushTrace(rec);
}

function controlEvent(action, detail = {}) {
  const rec = appendTrace({ kind: 'control', action, ...detail });
  console.log(`[control] ${action} ${JSON.stringify(detail)}`);
  return rec;
}

controlEvent('server-start', { port: PORT, host: HOST, state: { ...state } });

/* ---------------- 版本元数据（与磁盘产物一致） ---------------- */

const STATION_VERSIONS = {
  v1: {
    version: 'v1',
    buildId: 'v1-20261102',
    spec: '传统八方位风向名词规范（2024 手册）',
    releasedAt: '2024-03-01',
    base: '/station/releases/v1/',
    files: ['version.json', 'styles.css', 'app.js', 'wind-terms.json'],
  },
  v2: {
    version: 'v2',
    buildId: 'v2-20261201',
    spec: '十六方位与现代风场术语规范（2026 修订）',
    releasedAt: '2026-12-01',
    base: '/station/releases/v2/',
    files: ['version.json', 'styles.css', 'app.js', 'wind-terms.json'],
  },
};

const LEGACY_PACKAGES = {
  v1: {
    version: 'v1',
    buildId: 'legacy-v1-7d21',
    entry: '/legacy/pkg/v1/app.v1.7d21.js',
    chunk: '/legacy/pkg/v1/chunks/wind-terms.v1.9f3a2c.json',
    chunkName: 'wind-terms.v1.9f3a2c.json',
  },
  v2: {
    version: 'v2',
    buildId: 'legacy-v2-4b88e0',
    entry: '/legacy/pkg/v2/app.v2.4b88e0.js',
    chunk: '/legacy/pkg/v2/chunks/wind-terms.v2.2c91e7.json',
    chunkName: 'wind-terms.v2.2c91e7.json',
  },
};

/* ---------------- HTTP 工具 ---------------- */

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, text, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

function sendFile(res, filePath, headers = {}) {
  let data;
  try {
    data = fs.readFileSync(filePath);
  } catch {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': data.length,
    ...headers,
  });
  res.end(data);
  return true;
}

/** 防目录穿越：把 URL 相对路径限制在 root 内 */
function safeJoin(root, relPath) {
  const resolved = path.resolve(root, '.' + (relPath.startsWith('/') ? relPath : '/' + relPath));
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

/** 这些路径属于「发布链路」，断线模拟时直接断连 */
function isReleasePath(p) {
  return (
    p.startsWith('/station/releases/') ||
    p === '/station/' ||
    p === '/station' ||
    p.startsWith('/legacy/pkg/') ||
    p === '/legacy/' ||
    p === '/legacy' ||
    p === '/api/release' ||
    p === '/api/legacy'
  );
}

/* ---------------- 服务器 ---------------- */

const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;

  // 断线闸门：发布链路请求直接销毁连接（浏览器侧为连接重置/失败）
  if (state.network === 'offline' && req.method === 'GET' && isReleasePath(p)) {
    const rec = appendTrace({
      kind: 'request', method: req.method, path: p + url.search, status: 'DROP',
      ms: Date.now() - started, note: 'network=offline 闸门直接断连',
    });
    console.log(`[drop ] ${req.method} ${p} -> socket destroyed (trace #${rec.id})`);
    try { req.socket.destroy(); } catch { /* noop */ }
    return;
  }

  // 记录请求结果（在 res finish 时落状态码与耗时，并写入 JSONL）
  const rec = recordRequestStart({
    kind: 'request', method: req.method, path: p + url.search,
    status: 0, ms: 0, ua: (req.headers['user-agent'] || '').slice(0, 100),
  });
  res.on('finish', () => {
    rec.status = res.statusCode;
    rec.ms = Date.now() - started;
    persistTrace(rec);
  });
  res.on('close', () => {
    // 客户端中断且没有 finish 时，至少把已知道的信息落盘一次
    if (rec.status === 0 && !res.writableEnded) {
      rec.status = 'ABORTED';
      rec.ms = Date.now() - started;
      persistTrace(rec);
    }
  });

  try {
    /* ---------- 控制 API ---------- */
    if (p === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, service: 'frostbridge-lab', time: Date.now() });
    }

    if (p === '/api/state' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, state: { ...state }, serverTime: Date.now() });
    }

    if (p === '/api/release' && req.method === 'GET') {
      return sendJson(res, 200, {
        channel: 'station',
        published: state.stationPublished,
        versions: STATION_VERSIONS,
      });
    }

    if (p === '/api/legacy' && req.method === 'GET') {
      return sendJson(res, 200, {
        channel: 'legacy',
        published: state.legacyPublished,
        packages: LEGACY_PACKAGES,
      });
    }

    if (p === '/api/trace' && req.method === 'GET') {
      const limit = Math.min(Number(url.searchParams.get('limit') || 300), TRACE_MAX);
      // 过滤掉仍在途（status=0）的请求记录，避免控制台把自己刚发出的轮询显示成 0
      const records = trace.slice(-limit).filter((r) => r.status !== 0);
      return sendJson(res, 200, { ok: true, records });
    }

    if (p === '/control/publish' && req.method === 'POST') {
      const body = await readBody(req);
      const channel = body.channel;
      const version = body.version;
      if (!['station', 'legacy'].includes(channel) || !['v1', 'v2'].includes(version)) {
        return sendJson(res, 400, { ok: false, error: 'channel 必须是 station|legacy，version 必须是 v1|v2' });
      }
      if (channel === 'station') state.stationPublished = version;
      else state.legacyPublished = version;
      controlEvent('publish', { channel, version });
      return sendJson(res, 200, { ok: true, state: { ...state } });
    }

    if (p === '/control/net' && req.method === 'POST') {
      const body = await readBody(req);
      const online = Boolean(body.online);
      state.network = online ? 'online' : 'offline';
      controlEvent('network', { network: state.network });
      return sendJson(res, 200, { ok: true, state: { ...state } });
    }

    if (p === '/control/reset' && req.method === 'POST') {
      state.stationPublished = 'v1';
      state.legacyPublished = 'v1';
      state.network = 'online';
      trace.length = 0;
      traceSeq = 0;
      try { fs.writeFileSync(TRACE_FILE, ''); } catch { /* noop */ }
      controlEvent('reset', { state: { ...state } });
      return sendJson(res, 200, { ok: true, state: { ...state } });
    }

    if (p === '/control/clear-trace' && req.method === 'POST') {
      trace.length = 0;
      traceSeq = 0;
      try { fs.writeFileSync(TRACE_FILE, ''); } catch { /* noop */ }
      controlEvent('clear-trace', {});
      return sendJson(res, 200, { ok: true });
    }

    /* ---------- 控制台页面 ---------- */
    if (p === '/control' || p === '/control/') {
      const file = path.join(WEB_ROOT, 'control.html');
      if (sendFile(res, file, { 'Cache-Control': 'no-cache' })) return;
      return sendText(res, 404, 'control.html missing');
    }

    /* ---------- 报告静态目录 ---------- */
    if (p.startsWith('/reports/')) {
      const rel = decodeURIComponent(p.slice('/reports/'.length));
      const file = safeJoin(REPORT_DIR, rel);
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
        if (sendFile(res, file, { 'Cache-Control': 'no-cache' })) return;
      }
      return sendJson(res, 404, { ok: false, error: 'report not found', path: p });
    }

    /* ---------- 根路径跳转 ---------- */
    if (p === '/' ) {
      res.writeHead(302, { Location: '/station/' });
      return res.end();
    }
    if (p === '/station') {
      res.writeHead(302, { Location: '/station/' });
      return res.end();
    }
    if (p === '/legacy') {
      res.writeHead(302, { Location: '/legacy/' });
      return res.end();
    }

    /* ---------- 正规通道 ---------- */
    // 外壳：始终返回「当前发布版本」的 index.html（HTML 不缓存，发布即时生效）
    if (p === '/station/') {
      const file = path.join(WEB_ROOT, 'station/releases', state.stationPublished, 'index.html');
      if (sendFile(res, file, { 'Cache-Control': 'no-cache' })) return;
      return sendText(res, 500, `station release ${state.stationPublished} index missing`);
    }

    // Service Worker（浏览器要求 sw.js 不能长缓存，便于更新）
    if (p === '/station/sw.js') {
      const file = path.join(WEB_ROOT, 'station/sw.js');
      if (sendFile(res, file, { 'Cache-Control': 'no-cache' })) return;
      return sendText(res, 404, 'sw.js missing');
    }

    // 版本化不可变包：/station/releases/vX/<file>，v1/v2 都保留
    let m = p.match(/^\/station\/releases\/(v[12])\/(.+)$/);
    if (m) {
      const [, ver, rel] = m;
      const file = safeJoin(path.join(WEB_ROOT, 'station/releases', ver), decodeURIComponent(rel));
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return sendFile(res, file, {
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Lab-Package': `station/${ver}/${path.basename(file)}`,
        });
      }
      return sendJson(res, 404, { ok: false, error: 'PACKAGE_NOT_FOUND', channel: 'station', version: ver, path: p });
    }

    /* ---------- 朴素通道（故障复现） ---------- */
    if (p === '/legacy/') {
      const file = path.join(WEB_ROOT, 'legacy/pkg', state.legacyPublished, 'index.html');
      if (sendFile(res, file, { 'Cache-Control': 'no-cache' })) return;
      return sendText(res, 500, `legacy package ${state.legacyPublished} index missing`);
    }

    m = p.match(/^\/legacy\/pkg\/(v[12])\/(.+)$/);
    if (m) {
      const [, ver, rel] = m;
      // 关键故障模拟：新包发布后，旧版本目录在服务器侧被「清理」
      if (state.legacyPublished !== ver) {
        return sendJson(res, 404, {
          ok: false,
          error: 'PACKAGE_REMOVED',
          channel: 'legacy',
          requestedPackage: LEGACY_PACKAGES[ver] ? LEGACY_PACKAGES[ver].chunk : p,
          requestedVersion: ver,
          currentPublished: state.legacyPublished,
          hint: '旧版按需 chunk 已随新包发布从发布目录移除；旧标签页首次点击因此失败，刷新 /legacy/ 加载当前版本即可恢复。',
        }, { 'Cache-Control': 'no-store', 'X-Lab-Package': `legacy/${ver}(removed)` });
      }
      const file = safeJoin(path.join(WEB_ROOT, 'legacy/pkg', ver), decodeURIComponent(rel));
      if (file && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return sendFile(res, file, {
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Lab-Package': `legacy/${ver}/${path.basename(file)}`,
        });
      }
      return sendJson(res, 404, { ok: false, error: 'PACKAGE_NOT_FOUND', channel: 'legacy', version: ver, path: p });
    }

    /* ---------- 其它 ---------- */
    if (p === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }

    return sendJson(res, 404, { ok: false, error: 'not found', path: p, hint: '试试 /station/ 或 /legacy/' });
  } catch (err) {
    if (err instanceof SyntaxError) return sendJson(res, 400, { ok: false, error: 'invalid JSON body' });
    console.error('[server error]', err);
    if (!res.headersSent) return sendJson(res, 500, { ok: false, error: String(err.message || err) });
    try { res.end(); } catch { /* noop */ }
  }
});

server.listen(PORT, HOST, () => {
  console.log('────────────────────────────────────────────────────────');
  console.log('  霜桥气象站 · 发布/缓存/断线实验室');
  console.log(`  地址: http://${HOST}:${PORT}`);
  console.log(`  正规说明页 : http://${HOST}:${PORT}/station/   (当前发布 ${state.stationPublished})`);
  console.log(`  故障复现页 : http://${HOST}:${PORT}/legacy/   (当前发布 ${state.legacyPublished})`);
  console.log(`  实验室控制台: http://${HOST}:${PORT}/control/`);
  console.log(`  轨迹文件   : ${TRACE_FILE}`);
  console.log('  重置: ./lab.sh reset   时间线: ./lab.sh timeline --headed');
  console.log('────────────────────────────────────────────────────────');
});

// 优雅退出
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log(`\n[server] received ${sig}, closing...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
