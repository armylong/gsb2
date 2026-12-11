#!/usr/bin/env node
/**
 * 零依赖静态文件服务器，供 verify/benchmark 与手动预览使用。
 * 用法: node scripts/serve.mjs [目录(默认 dist)] [端口(默认 4317, 0=随机)]
 * 启动后打印一行 `LISTENING http://127.0.0.1:<port> root=<abs>`，测试脚本据此取端口。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const rootArg = process.argv[2] || 'dist';
const portArg = Number(process.argv[3] || 4317);
const root = path.resolve(process.cwd(), rootArg);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

function sendFile(res, file, status = 200) {
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const cacheable = ext !== '.html' && ext !== '.json';
    res.writeHead(status, {
      'Content-Type': MIME[ext] ?? 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': cacheable ? 'public, max-age=3600' : 'no-cache',
      'X-Archive-Preview-Server': '1',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('method not allowed');
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }

  const file = path.normalize(path.join(root, pathname));
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  fs.stat(file, (err, stat) => {
    if (!err && stat.isFile()) {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
          'Content-Length': stat.size,
        });
        res.end();
        return;
      }
      sendFile(res, file);
      return;
    }
    // 目录或不存在：目录索引 → index.html；其余走 SPA 回退（本应用用 hash 路由，
    // 实际几乎不会走到这里，但保证直接刷新深路径时可用）。
    const indexFile = path.join(root, 'index.html');
    fs.access(indexFile, (accessErr) => {
      if (accessErr) {
        res.writeHead(404);
        res.end('dist/index.html missing — run `npm run build` first');
      } else {
        sendFile(res, indexFile, 200);
      }
    });
  });
});

server.on('error', (error) => {
  console.error(`[serve] failed: ${error.message}`);
  process.exit(1);
});

server.listen(portArg, '127.0.0.1', () => {
  const address = server.address();
  console.log(`LISTENING http://127.0.0.1:${address.port} root=${root}`);
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
