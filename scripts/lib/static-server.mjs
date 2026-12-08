// 极简静态服务器，用于“真实 Chrome”记录。
// 关键点：服务端自己记账（每个请求是否真的到达、返回了多少字节），
// 与浏览器侧 PerformanceResourceTiming 互为对照。
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
};

export async function startServer(rootDir, { port = 0, label = 'server' } = {}) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    const url = new URL(req.url, 'http://localhost');
    const rel = url.pathname === '/' ? '/index.html' : url.pathname;
    const filePath = path.join(rootDir, rel);
    const record = (status, bytes, matchedFile) => {
      log.push({
        at: started,
        method: req.method,
        path: url.pathname,
        status,
        bytes,
        file: matchedFile,
        ms: Date.now() - started,
        ua: req.headers['user-agent'],
      });
    };

    try {
      if (!filePath.startsWith(rootDir)) throw new Error('path traversal');
      const info = await stat(filePath);
      if (!info.isFile()) throw new Error('not a file');
      const body = await readFile(filePath);
      const type = MIME[path.extname(filePath)] || 'application/octet-stream';
      // 故意不做压缩：让传输字节与构建产物字节一一对应，便于两处对账。
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': String(body.length),
        'Cache-Control': 'public, max-age=3600',
      });
      res.end(body);
      record(200, body.length, path.relative(rootDir, filePath));
    } catch (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': '0' });
      res.end();
      record(404, 0, null);
    }
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    label,
    baseUrl,
    log,
    takeLog() {
      return log.slice();
    },
    clearLog() {
      log.length = 0;
    },
    async close() {
      await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}
