'use strict';

/**
 * 本地静态服务器
 *   - 仅服务 web/ 目录
 *   - /api/parts/*.json 支持 ?delay=ms 制造可复现的网络延迟
 *   - 每次请求都打印结构化日志（JSON line），测试端据此统计“有意/无意下载”
 *   - 响应一律 no-store，保证去重完全由页面逻辑负责，便于验证
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const ROOT = path.resolve(__dirname, '..', 'web');
const PORT = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = decodeURIComponent(url.pathname);
  const delay = Number(url.searchParams.get('delay') || 0);
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(ROOT, safePath === '/' ? 'index.html' : safePath);

  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403).end('forbidden');
    return;
  }

  const serve = () => {
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        console.log(JSON.stringify({
          ts: Date.now(), method: req.method, path: pathname, status: 404, delay,
        }));
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(buf);
      console.log(JSON.stringify({
        ts: Date.now(), method: req.method, path: pathname,
        status: 200, bytes: buf.length, delay,
      }));
    });
  };

  if (delay > 0) setTimeout(serve, delay);
  else serve();
});

server.listen(PORT, () => {
  console.log(JSON.stringify({ event: 'listening', port: PORT, root: ROOT }));
});
