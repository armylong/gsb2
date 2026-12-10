// 极简静态服务器：把两份构建产物挂在同一个 origin 下，
// /optimized/ -> dist/optimized，/baseline/ -> dist/baseline。
// 证据采集脚本与人工预览都用它；no-store 保证每次采集都是冷缓存语义。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// 本文件位于 <repo>/scripts/lib/，仓库根需要回退两级
export const REPO_ROOT = path.resolve(__dirname, '../..');
export const DIST_ROOT = path.join(REPO_ROOT, 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function safeJoin(root, urlPath) {
  const rootNorm = path.normalize(root);
  const filePath = path.normalize(path.join(rootNorm, urlPath));
  if (filePath !== rootNorm && !filePath.startsWith(rootNorm + path.sep)) return null;
  return filePath;
}

export function startStaticServer({ root = DIST_ROOT, port = 4187 } = {}) {
  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      let p = decodeURIComponent(u.pathname);

      if (p === '/') {
        res.writeHead(302, { Location: '/optimized/' });
        return res.end();
      }
      if (p === '/optimized' || p === '/baseline') {
        res.writeHead(301, { Location: `${p}/` });
        return res.end();
      }
      if (p.endsWith('/')) p += 'index.html';

      const filePath = safeJoin(root, p);
      if (!filePath) {
        res.writeHead(403);
        return res.end('forbidden');
      }
      fs.stat(filePath, (err, st) => {
        if (err || !st.isFile()) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end(`not found: ${p}`);
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'content-type': MIME[ext] || 'application/octet-stream',
          'cache-control': 'no-store',
        });
        fs.createReadStream(filePath).pipe(res);
      });
    } catch (e) {
      res.writeHead(500);
      res.end(String(e));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actualPort = server.address().port;
      resolve({
        server,
        port: actualPort,
        baseUrl: `http://127.0.0.1:${actualPort}`,
        close: () =>
          new Promise((r) => {
            server.close(() => r());
          }),
      });
    });
  });
}

// 直接运行：node scripts/static-server.mjs
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 4187);
  startStaticServer({ port }).then((s) => {
    console.log(`[static] serving ${DIST_ROOT}`);
    console.log(`[static] optimized: http://127.0.0.1:${s.port}/optimized/`);
    console.log(`[static] baseline : http://127.0.0.1:${s.port}/baseline/`);
    const shutdown = () => s.close().then(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}
