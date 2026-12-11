// 本地工位服务：
//   /              → 版本入口页
//   /v1/ /v2/      → 两套独立生产构建（SPA fallback）
//   /api/shifts    → 班次清单
//   /api/stream    → 复盘数据流，按 profile 限速 + 延迟，模拟现场慢网
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(root, 'dist');
const dataDir = join(root, 'data');
const port = Number(process.env.PORT ?? 5177);

const PROFILES = {
  lan: { kbps: 0, delayMs: 0 },
  fast4g: { kbps: 1500, delayMs: 80 },
  slow: { kbps: 400, delayMs: 400 },
  edge: { kbps: 150, delayMs: 800 },
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// 文本类资源预压缩一次并缓存；数据文件同理。
const gzCache = new Map();
function gzipped(path) {
  let entry = gzCache.get(path);
  if (!entry) {
    const raw = readFileSync(path);
    entry = { raw, gz: gzipSync(raw, { level: 9 }) };
    gzCache.set(path, entry);
  }
  return entry;
}

function sendStatic(req, res, path) {
  if (!existsSync(path)) {
    res.writeHead(404).end('not found');
    return;
  }
  const acceptGz = /gzip/.test(req.headers['accept-encoding'] ?? '');
  const canGz = ['.js', '.mjs', '.css', '.html', '.json', '.svg', '.txt'].includes(extname(path));
  if (canGz && acceptGz) {
    const { raw, gz } = gzipped(path);
    res.writeHead(200, {
      'Content-Type': MIME[extname(path)] ?? 'application/octet-stream',
      'Content-Encoding': 'gzip',
      'Content-Length': gz.length,
      'Cache-Control': 'no-cache',
      'Vary': 'Accept-Encoding',
    });
    res.end(gz);
    void raw;
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(path)] ?? 'application/octet-stream',
    'Content-Length': statSync(path).size,
    'Cache-Control': 'no-cache',
  });
  createReadStream(path).pipe(res);
}

function serveVariant(req, res, variant, urlPath) {
  const base = join(distDir, variant);
  if (!existsSync(base)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      .end(`构建产物 dist/${variant} 不存在，请先运行 npm run build`);
    return;
  }
  let rel = decodeURIComponent(urlPath === '/' ? '/index.html' : urlPath);
  let file = normalize(join(base, rel));
  if (!file.startsWith(base)) {
    res.writeHead(403).end('forbidden');
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(base, 'index.html');
  sendStatic(req, res, file);
}

function handleShifts(req, res) {
  const metaPath = join(dataDir, 'meta.json');
  if (!existsSync(metaPath)) {
    res.writeHead(503, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: '数据未生成，请先 npm run build' }));
    return;
  }
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const body = JSON.stringify({
    shifts: meta.shifts.map((s) => ({
      shiftId: s.shiftId,
      boxes: s.boxes,
      bytes: s.bytes,
      startedAt: s.startedAt,
    })),
  });
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }).end(body);
  void req;
}

function handleStream(req, res, url) {
  const shiftId = url.searchParams.get('shift') ?? '';
  const profile = PROFILES[url.searchParams.get('profile') ?? 'slow'] ?? PROFILES.slow;
  const dataFile = join(dataDir, `${shiftId}.txt`);
  if (!existsSync(dataFile)) {
    res.writeHead(404).end('unknown shift');
    return;
  }
  const { raw, gz } = gzipped(dataFile);
  const useGz = /gzip/.test(req.headers['accept-encoding'] ?? '');
  const payload = useGz ? gz : raw;
  const chunkSize = 16 * 1024;

  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    ...(useGz ? { 'Content-Encoding': 'gzip' } : {}),
    'X-Total-Bytes': String(payload.length),
    'Cache-Control': 'no-store',
    'Vary': 'Accept-Encoding',
  });

  let offset = 0;
  let closed = false;
  req.on('close', () => { closed = true; }); // 客户端 abort 后停止推送，服务端不再做无用功

  const push = () => {
    if (closed) return;
    if (offset >= payload.length) {
      res.end();
      return;
    }
    const chunk = payload.subarray(offset, offset + chunkSize);
    offset += chunk.length;
    const ok = res.write(chunk);
    if (!ok) {
      res.once('drain', schedule);
    } else {
      schedule();
    }
  };

  const schedule = () => {
    if (closed) return;
    // kbps = 千比特/秒；每块 16KB 的传输间隔 = 块大小*8 / 比特率
    const rateDelay = profile.kbps > 0 ? (chunkSize * 8 * 1000) / (profile.kbps * 1000) : 0;
    setTimeout(push, rateDelay);
  };

  // 链路首包延迟
  setTimeout(push, profile.delayMs);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (p === '/api/shifts') return handleShifts(req, res);
    if (p === '/api/stream') return handleStream(req, res, url);
    const m = p.match(/^\/(v1|v2)(\/.*)?$/);
    if (m) return serveVariant(req, res, m[1], m[2] ?? '/');
    if (p === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>工位台入口</title>
<style>body{font-family:-apple-system,'PingFang SC',sans-serif;background:#0e1118;color:#dce4f2;display:flex;gap:24px;align-items:center;justify-content:center;height:100vh;margin:0}
a{color:#4f9dff;font-size:20px;text-decoration:none;border:1px solid #2a3548;padding:28px 44px;border-radius:12px;background:#161c28}</style></head>
<body><a href="/v1/">构建版本 v1</a><a href="/v2/">构建版本 v2</a></body></html>`);
    }
    res.writeHead(404).end('not found');
  } catch (err) {
    res.writeHead(500).end(String(err));
  }
});

server.listen(port, () => {
  console.log(`工位台服务: http://localhost:${port}/  (v1 → /v1/, v2 → /v2/)`);
  console.log(`慢链路画像: ${Object.entries(PROFILES).map(([k, v]) => `${k}=${v.kbps}kbps/${v.delayMs}ms`).join(', ')}`);
});
