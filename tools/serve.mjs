#!/usr/bin/env node
// 零依赖本地静态服务器：正确的 MIME、基础 Range 支持（视频拖动/首帧）、
// 路径穿越防护。既可以 CLI 运行，也可以被测试 runner 以函数方式内嵌启动。
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, normalize, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function startServer(root = ROOT, options = {}) {
  const host = options.host || '127.0.0.1';
  const port = Number(options.port ?? process.env.PORT ?? 4517);

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${host}`);
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === '/') pathname = '/index.html';

      const filePath = normalize(join(root, pathname));
      if (!filePath.startsWith(root + '/') && filePath !== root) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!existsSync(filePath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const info = await stat(filePath);
      if (info.isDirectory()) {
        const index = join(filePath, 'index.html');
        if (existsSync(index)) {
          return serveFile(index, req, res, root);
        }
        res.writeHead(403);
        res.end('Directory listing disabled');
        return;
      }
      return serveFile(filePath, req, res, root);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Server error: ${err.message}`);
    }
  });

  return new Promise((resolvePromise, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      resolvePromise({
        server,
        port: address.port,
        host,
        url: `http://${host}:${address.port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

async function serveFile(filePath, req, res, root) {
  const ext = extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const data = await readFile(filePath);
  const total = data.length;

  const baseHeaders = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    // 演练环境禁止缓存，保证测试每次拿到最新代码
    'Cache-Control': 'no-store',
  };

  const range = req.headers.range;
  if (range && /^bytes=\d*-\d*$/.test(range)) {
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : total - 1;
    if (match[1] === '' && match[2]) {
      // bytes=-N：最后 N 字节
      start = Math.max(0, total - Number(match[2]));
      end = total - 1;
    }
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      res.end();
      return;
    }
    end = Math.min(end, total - 1);
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': end - start + 1,
    });
    res.end(data.subarray(start, end + 1));
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': total });
  res.end(data);
}

// 直接运行：node tools/serve.mjs [port]
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const portArg = process.argv[2] ? Number(process.argv[2]) : undefined;
  startServer(ROOT, { port: portArg || 4517 })
    .then(({ url }) => {
      console.log(`镜尺 MirrorFit 本地演练服务已启动: ${url}`);
      console.log('按 Ctrl+C 停止');
    })
    .catch((err) => {
      console.error('启动失败:', err);
      process.exit(1);
    });
}
