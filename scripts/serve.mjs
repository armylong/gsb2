/*
 * serve.mjs —— 植物志发布产物本地静态服务器
 *
 * 用法：
 *   node scripts/serve.mjs <产物目录> [--mount /前缀] [--port 端口] [--host 127.0.0.1]
 *
 * 示例：
 *   node scripts/serve.mjs dist/root --port 8788                      # 根目录挂载
 *   node scripts/serve.mjs dist/sub  --mount /flora --port 8789       # 档案站一层子目录
 *   node scripts/serve.mjs samples/broken-release --mount /archive/flora --port 8790
 *
 * 只有 mount 前缀下的路径会映射到产物目录；前缀之外（例如损坏样例里硬编码的
 * /assets/...）一律 404，从而真实复现子目录部署故障。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

function parseArgs(argv) {
  const positional = [];
  const opts = { port: 8787, host: '127.0.0.1', mount: '/' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mount') opts.mount = argv[++i] || '/';
    else if (arg.startsWith('--mount=')) opts.mount = arg.slice('--mount='.length);
    else if (arg === '--port') opts.port = Number(argv[++i]) || opts.port;
    else if (arg.startsWith('--port=')) opts.port = Number(arg.slice('--port='.length)) || opts.port;
    else if (arg === '--host') opts.host = argv[++i] || opts.host;
    else if (arg.startsWith('--host=')) opts.host = arg.slice('--host='.length);
    else positional.push(arg);
  }
  return { dirArg: positional[0], opts };
}

function normalizeMount(mount) {
  let m = mount || '/';
  if (!m.startsWith('/')) m = '/' + m;
  if (!m.endsWith('/')) m = m + '/';
  return m; // 始终以 / 结尾，例如 /flora/ 或 /archive/flora/
}

function sendText(res, status, text, extraHeaders = {}) {
  const body = Buffer.from(text);
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    ...extraHeaders
  });
  res.end(body);
}

export function createServer({ distDir, mount = '/', host = '127.0.0.1', port = 8787, onRequest } = {}) {
  const rootDir = path.resolve(distDir);
  const mountPrefix = normalizeMount(mount); // '/' 或 '/flora/'

  if (!fs.existsSync(rootDir)) {
    throw new Error(`产物目录不存在：${rootDir}（请先运行 npm run build / npm run make:broken）`);
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || `${host}:${port}`}`);
    } catch {
      sendText(res, 400, 'Bad Request');
      return;
    }
    const pathname = decodeURIComponent(url.pathname);

    const log = (status, resolved) => {
      const line = `${req.method} ${pathname} -> ${status} ${Date.now() - started}ms ${resolved || ''}`;
      console.log(`[serve ${mountPrefix}] ${line}`);
      onRequest?.({ method: req.method, pathname, status, mount: mountPrefix, resolved });
    };

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      log(405);
      sendText(res, 405, 'Method Not Allowed');
      return;
    }

    // 挂载前缀匹配；根挂载 '/' 匹配全部
    if (mountPrefix !== '/' && !pathname.startsWith(mountPrefix)) {
      log(404, `outside-mount (mount=${mountPrefix})`);
      sendText(
        res,
        404,
        `404 Not Found\n请求路径 ${pathname} 不在挂载前缀 ${mountPrefix} 之下。\n` +
        `本服务器只把 ${mountPrefix} 映射到 ${rootDir}\n` +
        `（这正是子目录部署中硬编码 /assets/... 的错误请求会落到的位置）。`
      );
      return;
    }

    // 去掉挂载前缀得到产物内相对路径
    let relPath = mountPrefix === '/'
      ? pathname.replace(/^\/+/, '')
      : pathname.slice(mountPrefix.length);
    relPath = relPath.split('?')[0];

    // 目录 → index.html
    let fsPath = path.join(rootDir, relPath);
    try {
      const st = fs.statSync(fsPath);
      if (st.isDirectory()) fsPath = path.join(fsPath, 'index.html');
    } catch {
      // 不存在则继续走文件读取以返回 404
    }

    // 防路径穿越
    const normalized = path.normalize(fsPath);
    if (!normalized.startsWith(rootDir + path.sep) && normalized !== rootDir) {
      log(403, 'path-traversal-blocked');
      sendText(res, 403, '403 Forbidden');
      return;
    }

    fs.readFile(normalized, (err, data) => {
      if (err) {
        log(404, path.relative(rootDir, normalized));
        sendText(
          res,
          404,
          `404 Not Found: ${pathname}\n（挂载 ${mountPrefix} → ${rootDir}，产物内路径 ${relPath || '/'}）`
        );
        return;
      }
      const ext = path.extname(normalized).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': data.length,
        'Cache-Control': 'no-cache' // 样例检查期间始终取最新产物
      });
      if (req.method === 'HEAD') res.end();
      else res.end(data);
      log(200, path.relative(rootDir, normalized));
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve({ server, rootDir, mountPrefix, address: server.address() }));
  });
}

async function main() {
  const { dirArg, opts } = parseArgs(process.argv.slice(2));
  if (!dirArg) {
    console.error('用法: node scripts/serve.mjs <产物目录> [--mount /前缀] [--port 端口]');
    process.exit(2);
  }
  const { server, rootDir, mountPrefix, address } = await createServer({
    distDir: path.resolve(dirArg),
    mount: opts.mount,
    host: opts.host,
    port: opts.port
  });
  console.log(`[serve] 产物 ${rootDir}`);
  console.log(`[serve] 挂载 ${mountPrefix} @ http://${opts.host}:${address.port}/  (Ctrl-C 停止)`);
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (import.meta.url === `file://${process.argv[1]}` || path.resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[serve] 启动失败：', err);
    process.exit(1);
  });
}
