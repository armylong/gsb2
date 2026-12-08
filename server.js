#!/usr/bin/env node
/**
 * 本地静态服务器 + 可重放网络模拟 + 故障注入。
 *
 * 网络模型：所有同源响应共享一个令牌桶，按字节调度并流式输出。
 * 优先级（高 → 低）：
 *   0  目录与目录自身资源（/、/app.css、/app.js、/sw.js、/docs/manifest.json）
 *   1  用户导航 / 点击 / 页面内正常 fetch（无 x-prewarm 头）
 *   2  预热请求（x-prewarm: 1）
 * 高优先级等待者先拿令牌；只要存在更高优先级等待者，低优先级不会被调度。
 * 因此用户点击时预热会立即让出带宽，目录在慢网下也不会被预热拖慢。
 *
 * 路由（全部可重放）：
 *   GET  /                                  目录首屏（支持 ?net=&strategy=&fault=&autorun=）
 *   GET  /docs/{install,calibration,maintenance}/   三册说明，可单独访问
 *   GET  /docs/{id}/(data.json|page.css|page.js|assets/*)
 *   GET  /docs/manifest.json                资产清单与字节数
 *   GET  /routes.json                       路由/参数/网速档位清单
 *   GET  /__net    POST /__net              读取/切换网速档位
 *   GET  /__fault  POST /__fault            读取/设置预热故障注入
 *   POST /__reset                           清空统计与缓存（由页面调用 SW）
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const publicDir = join(root, 'public');
const PORT = Number(process.env.PORT || 48999);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const NET_MODES = {
  fast: { rate: Infinity, latencyMs: 0, label: '本机直连' },
  slow: { rate: 48 * 1024, latencyMs: 350, label: '慢网 48 KB/s' },
  slow3g: { rate: 24 * 1024, latencyMs: 700, label: '极慢 24 KB/s' },
};

let netMode = 'fast';
let fault = { mode: 'none', pattern: '', remaining: 0 };

// 正在传输的响应，path -> 可变优先级对象。用户点击同一块内容时，Service Worker
// 调用 POST /__promote 就地提升在途预热的优先级，复用同一条连接、不重复下载。
const active = new Map();

const net = () => NET_MODES[netMode];

/* ---------- 共享令牌桶调度 ---------- */
// 全站只有一个桶：任何时刻只服务“当前最高优先级、最早到达”的一个等待者，
// 因此慢网下预热永远排不到目录/用户前面。每次授予即出队，调用方拿到的字节
// 数就是本次可以写出的字节数。
const MAX_WRITE = 8192; // 单次授予上限，避免高优先级长时间独占调度循环
let tokens = 0;
let lastRefill = performance.now();
let waiters = [];
let pumpTimer = null;

function refill() {
  const now = performance.now();
  const rate = net().rate;
  if (rate === Infinity) {
    tokens = 1e12;
  } else {
    tokens = Math.min(tokens + (now - lastRefill) * rate / 1000, Math.max(rate * 0.2, 8192));
  }
  lastRefill = now;
}

function requestTokens(bytes, prioRef, signal) {
  const rate = net().rate;
  if (rate === Infinity) return Promise.resolve(bytes);
  return new Promise((resolve) => {
    const waiter = { bytes, prioRef, resolve, signal };
    waiter.onAbort = () => {
      waiters = waiters.filter((w) => w !== waiter);
      resolve(false);
    };
    if (signal) {
      if (signal.aborted) return resolve(false);
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }
    waiters.push(waiter);
    schedule();
  });
}

function schedule() {
  if (pumpTimer) return;
  pumpTimer = setTimeout(pump, 0);
}

function pump() {
  pumpTimer = null;
  refill();
  const rate = net().rate;

  while (waiters.length > 0) {
    // 严格优先级：每一轮都重新取最高优先级的队头。
    // 同优先级内 FIFO（push 顺序 + filter/查找顺序）。
    let idx = 0;
    for (let i = 1; i < waiters.length; i++) {
      if (waiters[i].prioRef.priority < waiters[idx].prioRef.priority) idx = i;
    }
    const head = waiters[idx];
    const headPriority = head.prioRef.priority;
    const cap = headPriority <= 1 ? MAX_WRITE : Math.min(MAX_WRITE, 2048);
    const grant = Math.min(head.bytes, cap);
    if (tokens < grant) break;
    tokens -= grant;
    waiters.splice(idx, 1);
    head.signal?.removeEventListener('abort', head.onAbort);
    head.resolve(grant);
    // 让出事件循环，避免长时间阻塞在同步循环里
    if (waiters.length > 0) { pumpTimer = setTimeout(pump, 0); return; }
  }

  if (waiters.length > 0) {
    const minNeed = Math.min(...waiters.map((w) => Math.min(w.bytes, w.prioRef.priority <= 1 ? MAX_WRITE : 2048))) - tokens;
    const delay = rate === Infinity ? 0 : Math.max(4, Math.ceil(Math.max(1, minNeed) / rate * 1000));
    pumpTimer = setTimeout(pump, delay);
  } else if (tokens < 0) {
    tokens = 0;
  }
}

async function streamBody(res, buf, prioRef, signal) {
  if (net().rate === Infinity) {
    res.end(buf);
    return;
  }
  let offset = 0;
  try {
    while (offset < buf.length) {
      if (signal?.aborted) return;
      const budget = await requestTokens(Math.min(8192, buf.length - offset), prioRef, signal);
      if (budget === false) return;
      if (res.writableEnded || res.destroyed) return;
      const end = Math.min(offset + budget, buf.length);
      res.write(buf.subarray(offset, end));
      offset = end;
      await backpressure(res);
    }
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end();
  }
}

function backpressure(res) {
  if (!res.writableNeedDrain) return Promise.resolve();
  return new Promise((resolve) => res.once('drain', resolve));
}

function priorityOf(req, path) {
  if (req.headers['x-prewarm'] === '1') return 2;
  if (path === '/' || path === '/index.html' || path.startsWith('/app.')
    || path === '/sw.js' || path === '/docs/manifest.json' || path === '/routes.json') return 0;
  return 1;
}

function delayFor(priority, path) {
  const base = net().latencyMs;
  if (priority === 0) return Math.min(base, 40);
  // 说明页入口（HTML 文档）尽快到达，让点击后立刻看到加载占位；
  // 数据与插图仍按用户优先级排队，不因此抢占目录带宽。
  if (priority === 1 && path.endsWith('/')) return Math.min(base, 120);
  return base;
}

function json(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
    ...extraHeaders,
  });
  res.end(body);
}

function queryToSettings(url) {
  const q = url.searchParams;
  if (q.get('net') && NET_MODES[q.get('net')]) netMode = q.get('net');
  if (q.get('fault')) {
    const raw = q.get('fault');
    if (raw === 'none' || raw === 'clear') {
      fault = { mode: 'none', pattern: '', remaining: 0 };
    } else {
      const [modePart, patternPart] = raw.split(':');
      fault = {
        mode: modePart || 'prewarm-503',
        pattern: patternPart ? patternPart.replace(/[^a-zA-Z0-9_./-]/g, '') : '',
        remaining: Number(q.get('count') || 1),
      };
    }
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const path = url.pathname;
  queryToSettings(url);

  // 客户端主动断开（用户点击导致 SW abort 预热）时释放令牌等待
  const abort = new AbortController();
  res.on('close', () => { if (!res.writableEnded) abort.abort(); });

  if (path === '/__promote' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req) || '{}');
    const promoted = [];
    for (const [p, ref] of active) {
      if (body.path ? p === body.path : true) {
        if (ref.priority > 1) {
          ref.priority = 1;
          promoted.push(p);
        }
      }
    }
    schedule();
    return json(res, 200, { promoted, active: [...active.keys()] });
  }

  if (path === '/__net') {
    if (req.method === 'GET') return json(res, 200, { mode: netMode, modes: NET_MODES });
    if (req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      if (!NET_MODES[body.mode]) return json(res, 400, { error: `unknown mode: ${body.mode}`, modes: Object.keys(NET_MODES) });
      netMode = body.mode;
      return json(res, 200, { mode: netMode, modes: NET_MODES });
    }
    return json(res, 405, { error: 'method not allowed' });
  }

  if (path === '/__fault') {
    if (req.method === 'GET') return json(res, 200, fault);
    if (req.method === 'POST') {
      const body = JSON.parse(await readBody(req) || '{}');
      if (body.clear) {
        fault = { mode: 'none', pattern: '', remaining: 0 };
      } else {
        fault = {
          mode: String(body.mode || 'prewarm-503'),
          pattern: String(body.pattern || ''),
          remaining: Number.isFinite(body.count) ? body.count : 1,
        };
      }
      return json(res, 200, fault);
    }
    return json(res, 405, { error: 'method not allowed' });
  }

  if (path === '/routes.json') {
    return json(res, 200, await routes());
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return json(res, 405, { error: 'method not allowed' });
  }

  const priority = priorityOf(req, path);

  // 目录路径重定向，保证 Service Worker 的规范化 key 一致
  if (path === '/docs/install' || path === '/docs/calibration' || path === '/docs/maintenance') {
    res.writeHead(308, { location: `${path}/`, 'cache-control': 'no-store' });
    return res.end();
  }

  if (shouldFail(req)) {
    fault.remaining -= 1;
    await sleep(delayFor(priority, path));
    res.writeHead(503, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-fault': 'prewarm-503',
      'x-net-mode': netMode,
    });
    res.end('prewarm injected failure');
    if (process.env.LOG_REQUESTS === '1') console.log(`[503] ${path} prewarm-fault remaining=${fault.remaining}`);
    return;
  }

  let filePath = path === '/' || path === '/index.html'
    ? join(publicDir, 'index.html')
    : join(publicDir, safePath(path));
  if (filePath === null) return json(res, 400, { error: 'bad path' });

  if (!extname(filePath)) filePath = join(filePath, 'index.html');

  await sleep(delayFor(priority, path));

  let buf;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' });
    buf = await readFile(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(`not found: ${path}`);
    } else {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('server error');
      console.error(err);
    }
    return;
  }

  const headers = {
    'content-type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-store',
    'x-net-mode': netMode,
    'x-priority': priority === 0 ? 'catalog' : priority === 1 ? 'user' : 'prewarm',
  };
  const isHead = req.method === 'HEAD';
  const prioRef = { priority };
  if (priority === 2) active.set(path, prioRef);
  res.writeHead(200, headers);
  if (isHead) { res.end(); return; }
  try {
    await streamBody(res, buf, prioRef, abort.signal);
    if (process.env.LOG_REQUESTS === '1') {
      console.log(`[200] p${priority} ${path} ${buf.byteLength}B${priority === 2 ? ' (prewarm)' : ''}`);
    }
  } catch (err) {
    console.error('stream failed', path, err.message);
  } finally {
    if (priority === 2) active.delete(path);
  }
});

function safePath(p) {
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const norm = normalize(decoded);
  if (!norm.startsWith('/') || norm.includes('..')) return null;
  return norm;
}

function shouldFail(req) {
  if (fault.mode !== 'prewarm-503') return false;
  if (req.headers['x-prewarm'] !== '1') return false;
  if (fault.remaining <= 0) return false;
  return fault.pattern ? req.url.split('?')[0].includes(fault.pattern) : true;
}

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

async function routes() {
  const manifest = JSON.parse(await readFile(join(publicDir, 'docs/manifest.json'), 'utf8').catch(() => '{"docs":{}}'));
  return {
    generatedBy: 'server.js',
    net: { current: netMode, modes: NET_MODES },
    fault: { current: fault, replay: 'POST /__fault {"mode":"prewarm-503","pattern":"/docs/calibration/data.json","count":1}' },
    routes: [
      { method: 'GET', path: '/', note: '目录首屏；查询参数 net、strategy、fault、autorun' },
      { method: 'GET', path: '/?strategy=off|eager|intent|shell&net=fast|slow|slow3g', note: '策略与网速组合，可直接重放' },
      { method: 'GET', path: '/?fault=prewarm-503:/docs/calibration/data.json', note: '预热故障注入' },
      { method: 'GET', path: '/docs/install/', note: '安装说明，独立入口' },
      { method: 'GET', path: '/docs/calibration/', note: '校准说明，独立入口' },
      { method: 'GET', path: '/docs/maintenance/', note: '保养说明，独立入口' },
      { method: 'GET', path: '/docs/manifest.json', note: '预热资产清单与字节数' },
      { method: 'GET', path: '/__net', note: '读取网速档位' },
      { method: 'POST', path: '/__net', note: '切换网速：{"mode":"slow"}' },
      { method: 'GET', path: '/__fault', note: '读取故障注入' },
      { method: 'POST', path: '/__promote', note: '把在途预热提升为用户优先级：{"path":"/docs/install/data.json"}' },
      { method: 'POST', path: '/__fault', note: '预热故障注入 / 清除' },
      { method: 'GET', path: '/routes.json', note: '本文件' },
    ],
    query: {
      net: Object.keys(NET_MODES),
      strategy: ['off', 'eager', 'intent', 'shell'],
      fault: ['none', 'prewarm-503:<path-prefix>'],
      autorun: ['sweep-fast', 'sweep-slow', 'dwell-click', 'overlap-click'],
    },
    manifest,
  };
}

server.listen(PORT, HOST, () => {
  console.log(`说明站已启动: http://${HOST}:${PORT}/`);
  console.log(`网速档位: ${Object.keys(NET_MODES).join(' / ')}；切换: POST /__net`);
  console.log('路由清单: /routes.json ；预热故障: POST /__fault');
});
