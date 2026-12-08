// 零依赖静态服务器。支持两个测试用查询参数：
//   ?delay=2500  延迟响应（模拟慢网络，验证窄屏加载中途调宽不重复初始化）
//   ?fail=1      返回 404（验证动态模块的失败与重试路径）
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.env.PORT || 8123);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.searchParams.get('fail')) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`404 simulated failure for ${url.pathname}`);
    return;
  }
  const delay = Number(url.searchParams.get('delay') || 0);
  if (delay > 0) await new Promise((r) => setTimeout(r, delay));

  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  if (rel === '') {
    const body = await readFile(join(ROOT, 'index.html'));
    res.writeHead(200, { 'content-type': MIME['.html'] });
    res.end(body);
    return;
  }
  const normalized = normalize(rel);
  if (normalized.startsWith('..')) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  const file = join(ROOT, normalized);
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
}).listen(PORT, () => console.log(`serving ${ROOT} on http://127.0.0.1:${PORT}`));
