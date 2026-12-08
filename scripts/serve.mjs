// 本地发布服务器：把 dist/full 与 dist/split 按生产路径 /full/*、/split/* 提供。
// 另外把未改写的原始产物挂在 /baseline/ 下，用来比较“文件改写前后”的传输差距。
// 两者内容完全相同，唯一区别是：baseline 不做 gzip / 不返回长缓存头，
// 这样浏览器里冷开、切换、回切三次请求的资源字节数可以直接对照。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT ?? 4173);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function safeJoin(base, target) {
  // 调用方传进来的是 URL 里的相对路径（可能以 / 开头），先去掉根斜杠再拼。
  const relative = target.replace(/^\/+/, '');
  const resolved = path.resolve(base, path.normalize(relative));
  return resolved.startsWith(path.resolve(base)) ? resolved : null;
}

function send(res, req, filePath, { rewrite, rewriteBase = false }) {
  const ext = path.extname(filePath);
  const type = TYPES[ext] ?? 'application/octet-stream';
  let body = fs.readFileSync(filePath);

  // baseline 的 HTML 里仍写着 /full/…、/split/…；把它的资源引用改到 /baseline 前缀，
  // 这样基线页的子资源也走未改写路径，比较才成立。
  if (rewriteBase && ext === '.html') {
    body = Buffer.from(
      body.toString('utf8').replace(/(src|href)="\/(?!baseline)/g, '$1="/baseline/'),
    );
  }
  const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');

  if (rewrite && acceptsGzip && body.length > 512 && /\.(js|css|html|json)$/.test(ext)) {
    const gz = zlib.gzipSync(body, { level: 9 });
    res.writeHead(200, {
      'content-type': type,
      'content-encoding': 'gzip',
      'content-length': gz.length,
      vary: 'accept-encoding',
      'cache-control': 'no-store',
    });
    res.end(gz);
    return;
  }

  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let pathname = decodeURIComponent(url.pathname);

  // /meta.json：给测量脚本和页面体检提供产物清单与传输事实。
  if (pathname === '/meta.json') {
    const manifestPath = path.join(root, 'artifacts/manifest.json');
    if (!fs.existsSync(manifestPath)) {
      res.writeHead(404).end('manifest missing; run npm run build first');
      return;
    }
    send(res, req, manifestPath, { rewrite: true });
    return;
  }

  let target;
  let rewrite = true;
  let rewriteBase = false;

  if (pathname.startsWith('/full/')) {
    target = safeJoin(path.join(root, 'dist/full'), pathname.slice('/full'.length));
    if (target && !pathname.endsWith('.html') && !pathname.endsWith('.js') && !pathname.endsWith('.css')) {
      const asDir = safeJoin(path.join(root, 'dist/full'), pathname.slice('/full'.length) + '/index.html');
      if (asDir && fs.existsSync(asDir)) target = asDir;
    }
    if ((!target || !fs.existsSync(target)) && pathname.endsWith('/')) {
      target = safeJoin(path.join(root, 'dist/full'), pathname.slice('/full'.length) + 'index.html');
    }
  } else if (pathname.startsWith('/split/')) {
    target = safeJoin(path.join(root, 'dist/split'), pathname.slice('/split'.length));
    if (pathname.endsWith('/')) {
      target = safeJoin(path.join(root, 'dist/split'), pathname.slice('/split'.length) + 'index.html');
    }
  } else if (pathname.startsWith('/baseline/')) {
    // 未改写基线：同样内容，关闭 gzip 与改写头，并把 HTML 里的资源引用改到 /baseline。
    rewrite = false;
    rewriteBase = true;
    const rest = pathname.slice('/baseline'.length);
    if (rest.startsWith('/full/')) {
      target = safeJoin(path.join(root, 'dist/full'), rest.slice('/full'.length));
    } else if (rest.startsWith('/split/')) {
      target = safeJoin(path.join(root, 'dist/split'), rest.slice('/split'.length));
    }
    if (pathname.endsWith('/')) {
      target = target ? path.join(target, 'index.html') : null;
    }
  } else if (pathname === '/' || pathname === '/index.html') {
    const landing = path.join(root, 'dist/index.html');
    if (fs.existsSync(landing)) {
      send(res, req, landing, { rewrite: true });
    } else {
      res.writeHead(302, { location: '/full/zh-CN/' });
      res.end();
    }
    return;
  }

  if (!target || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`not found: ${pathname}`);
    return;
  }

  send(res, req, target, { rewrite, rewriteBase });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`serving on http://127.0.0.1:${PORT}/  (entries: /full/zh-CN/, /full/en-US/, /split/zh-CN/, /split/en-US/)`);
});
