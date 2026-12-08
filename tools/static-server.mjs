import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

// 仅本地：把某个版本的产物目录作为静态站点提供（含 samples/ 与 sourcemap）。
// 不加缓存头，保证每轮冷开都重新取包。
export function startStaticServer(distDir, { samplesDir, port = 0 } = {}) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
  };
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    let filePath;
    if (urlPath.startsWith('/samples/')) {
      filePath = path.join(samplesDir, path.basename(urlPath));
    } else if (urlPath === '/' || urlPath === '/index.html') {
      filePath = path.join(distDir, 'index.html');
    } else {
      filePath = path.join(distDir, urlPath.replace(/^\/+/, ''));
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.statusCode = 404;
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        res.end('not found: ' + urlPath);
        return;
      }
      res.statusCode = 200;
      res.setHeader('content-type', mime[path.extname(filePath)] ?? 'application/octet-stream');
      res.setHeader('cache-control', 'no-store');
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}
