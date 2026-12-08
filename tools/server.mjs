#!/usr/bin/env node
/* ============================================================
 * server.mjs —— 试验台本地静态服务器（零依赖）
 *
 * 路由：
 *   /                      -> web/index.html   （拆分版试验台）
 *   /web/...               -> web/...
 *   /legacy/...            -> legacy/...        （拆分前对照版）
 *   任意静态资源加 ?delay=2600 -> 响应前人为延迟毫秒数
 *                             （用于复现慢网与“晚到资源”竞速）
 *
 * 所有响应带 Cache-Control: no-store，保证每轮取证都是冷加载语义。
 * 用法：node tools/server.mjs [port]
 * ============================================================ */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname, sep } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const webRoot = join(root, 'web');
const legacyRoot = join(root, 'legacy');
const port = Number(process.argv[2] || process.env.PORT || 8123);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function resolveUnder(baseDir, urlPath) {
  // URL 解析已规范化 ..；这里再解码并做目录包含校验，防穿越
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  const full = normalize(join(baseDir, rel));
  if (full !== baseDir && !full.startsWith(baseDir + sep)) return null;
  return full;
}

function safeResolve(urlPath) {
  const pathOnly = urlPath.split('?')[0];
  if (pathOnly === '/' || pathOnly === '') return join(webRoot, 'index.html');
  if (pathOnly === '/legacy' || pathOnly === '/legacy/') return join(legacyRoot, 'index.html');
  // /legacy/... 映射到仓库内 legacy 目录；其余路径全部视为拆分版 web 根下的资源
  if (pathOnly.startsWith('/legacy/')) return resolveUnder(legacyRoot, pathOnly.slice('/legacy'.length));
  return resolveUnder(webRoot, pathOnly);
}

const server = createServer(async (req, res) => {
  const started = Date.now();
  try {
    const u = new URL(req.url, `http://127.0.0.1:${port}`);
    const delay = Math.min(20000, Math.max(0, Number(u.searchParams.get('delay') || 0)));
    if (u.pathname === '/favicon.ico') {
      const icon = await readFile(join(webRoot, 'favicon.svg'));
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
      res.end(icon);
      return;
    }
    const file = safeResolve(u.pathname);
    if (!file) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('forbidden');
      return;
    }
    if (delay > 0) await sleep(delay);
    const data = await readFile(file);
    const type = MIME[extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-store',
      'x-bench-delay-ms': String(delay),
      'content-length': data.length
    });
    res.end(data);
    console.log(`[server] ${req.method} ${u.pathname}${u.search} -> ${file.replace(root + '/', '')} ${data.length}B delay=${delay}ms ${Date.now() - started}ms`);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('not found: ' + req.url);
      console.log(`[server] 404 ${req.url}`);
    } else {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('server error: ' + (err && err.message));
      console.error('[server] error', err);
    }
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`READY http://127.0.0.1:${port}/  (after=web, before=/legacy/)`);
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
