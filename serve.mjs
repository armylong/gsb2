// 零依赖本地静态服务器：根目录指向 web/，供页面与真实 Chrome 基准使用。
// 用法：node serve.mjs [port]，默认 127.0.0.1:8137；端口被占用时自动回退到随机端口。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), 'web');
const preferredPort = Number(process.argv[2] || process.env.PORT || 8137);
const host = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.i16': 'application/octet-stream',
  '.f32': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const handler = async (req, res) => {
  try {
    const url = new URL(req.url, `http://${host}:${preferredPort}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const filePath = normalize(join(root, pathname));
    if (!filePath.startsWith(root)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    const buf = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  } catch (err) {
    if (err.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    } else {
      res.writeHead(500); res.end(`500 ${err.message}`);
    }
  }
};

const server = createServer(handler);
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
    const fallback = createServer(handler);
    fallback.listen(0, host, () => {
      console.log(`端口 ${preferredPort} 被占用，已回退到 http://${host}:${fallback.address().port}/（根目录 ${root}）`);
    });
  } else {
    throw err;
  }
});
server.listen(preferredPort, host, () => {
  const actual = server.address().port;
  console.log(`thermal reader serving ${root} at http://${host}:${actual}/`);
});

export { server };
