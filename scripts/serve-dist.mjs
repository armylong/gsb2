/**
 * 生产构建静态服务器（零依赖，Node 内置 http/fs/zlib）。
 *
 * 用途：
 *   node scripts/serve-dist.mjs [distDir] [port]
 * 默认 serve dist/ 于 127.0.0.1:4180；对照版用 `npm run serve:bundleall`。
 *
 * 故障注入契约（测量脚本与页面故障条共用）：
 *   POST /__fault/on   开启：手册 chunk（/assets/manual-*.js）返回 404（no-store）
 *   POST /__fault/off  关闭：恢复正常
 *   GET  /__fault/state
 * 环境变量 FAULT_INIT=on 可让服务器启动即处于故障态。
 *
 * 文本资源按 Accept-Encoding 做 gzip（缓存压缩结果），哈希资源带 immutable 缓存头。
 */
import http from 'node:http';
import { readFile, stat, readdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const distDir = path.resolve(process.argv[2] || path.join(root, 'dist'));
const port = Number(process.argv[3] || process.env.PORT || 4180);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);
const gzipCache = new Map();

let fault = process.env.FAULT_INIT === 'on';

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/** 优化版构建里 manualChunks 固定产出 assets/manual-[hash].js。 */
function isManualChunk(pathname) {
  return /^\/assets\/manual-[^/]+\.js$/.test(pathname);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);

  // ---- 故障控制端点 ----
  if (pathname === '/__fault/state' && req.method === 'GET') {
    sendJson(res, 200, { fault });
    return;
  }
  if (pathname === '/__fault/on' && req.method === 'POST') {
    fault = true;
    console.log('[fault] ON  — manual chunk will 404');
    sendJson(res, 200, { ok: true, fault });
    return;
  }
  if (pathname === '/__fault/off' && req.method === 'POST') {
    fault = false;
    console.log('[fault] OFF — manual chunk restored');
    sendJson(res, 200, { ok: true, fault });
    return;
  }

  // ---- 故障注入：精准拦截手册 chunk ----
  if (fault && isManualChunk(pathname)) {
    const body = 'fault injection: manual chunk unavailable';
    console.log(`[fault] 404 ${pathname}`);
    res.writeHead(404, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
    return;
  }

  // ---- 静态文件 ----
  let rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let filePath = path.join(distDir, rel);
  if (!filePath.startsWith(distDir + path.sep) && filePath !== distDir) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  // 根路径：优先 index.html；对照构建入口叫 index.bundleall.html，则回退到 dist 下第一个 html
  if (pathname === '/') {
    const indexPath = path.join(distDir, 'index.html');
    try {
      const indexStat = await stat(indexPath);
      if (indexStat.isFile()) filePath = indexPath;
    } catch {
      const htmls = (await readdir(distDir)).filter((f) => f.endsWith('.html')).sort();
      if (htmls[0]) filePath = path.join(distDir, htmls[0]);
    }
  }

  try {
    const st = await stat(filePath);
    if (st.isDirectory()) filePath = path.join(filePath, 'index.html');
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const isHashedAsset = pathname.startsWith('/assets/');
    const cacheControl = isHashedAsset
      ? 'public, max-age=31536000, immutable'
      : 'no-cache';

    const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (acceptsGzip && COMPRESSIBLE.has(ext)) {
      let gz = gzipCache.get(filePath);
      if (!gz) {
        const raw = await readFile(filePath);
        gz = zlib.gzipSync(raw, { level: 6 });
        gzipCache.set(filePath, gz);
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Encoding': 'gzip',
        'Content-Length': gz.length,
        'Cache-Control': cacheControl,
        Vary: 'Accept-Encoding',
      });
      res.end(gz);
      return;
    }

    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': st.size,
      'Cache-Control': cacheControl,
    });
    createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`not found: ${pathname}`);
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[serve] ${distDir}`);
  console.log(`[serve] http://127.0.0.1:${port}/  (gzip on, fault=${fault ? 'ON' : 'off'})`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
