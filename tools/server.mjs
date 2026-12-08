// 本地静态服务器：
// - 普通文件正常返回，图片带长缓存头
// - manifest 中 kind=missing 的路径返回 404
// - flaky.json 中的路径前 N 次请求返回 500（可重复的失败-重试场景）
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');
const PORT = Number(process.env.PORT || 8123);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const manifest = JSON.parse(await readFile(join(SITE, 'data', 'manifest.json'), 'utf8'));
const flaky = JSON.parse(await readFile(join(SITE, 'data', 'flaky.json'), 'utf8'));
const missingPaths = new Set(
  manifest.batches.flatMap((b) => b.photos.filter((p) => p.kind === 'missing').map((p) => `/${p.src}`)),
);
const flakyHits = new Map(); // path -> 已失败次数
// 测量竞态时通过 LATENCY_MS 注入固定延迟，保证切换批次后旧请求才回包
const LATENCY_MS = Number(process.env.LATENCY_MS || 0);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = decodeURIComponent(url.pathname);

  // 失败注入
  if (missingPaths.has(pathname)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 missing sample (intentional)');
    return;
  }
  if (flaky[pathname]) {
    const failed = flakyHits.get(pathname) || 0;
    if (failed < flaky[pathname]) {
      flakyHits.set(pathname, failed + 1);
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '0' });
      res.end(`500 flaky sample (intentional, attempt ${failed + 1}/${flaky[pathname]})`);
      return;
    }
  }

  let filePath = normalize(join(SITE, pathname === '/' ? 'index.html' : pathname));
  if (!filePath.startsWith(SITE)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  if (LATENCY_MS && extname(filePath) === '.png') await wait(LATENCY_MS);
  try {
    const info = await stat(filePath);
    if (info.isDirectory()) filePath = join(filePath, 'index.html');
    const body = await readFile(filePath);
    const ext = extname(filePath);
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.png') headers['Cache-Control'] = 'public, max-age=3600';
    else headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 not found');
  }
});

server.listen(PORT, () => {
  const addr = server.address();
  console.log(`sample server: http://localhost:${addr.port}/`);
});
