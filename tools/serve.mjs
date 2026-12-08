#!/usr/bin/env node
/**
 * 封闭本地静态服务器（零依赖，Node 内置 http）。
 * 以仓库根目录为根，默认 http://127.0.0.1:8123/ 打开概况页 index.html。
 *
 * 用法：
 *   node tools/serve.mjs                # 默认 8943（避开本机其他任务常用的 8123）
 *   node tools/serve.mjs --port 8200
 *   npm start -- --port 8200
 *
 * 也可被评测脚本 import：import { startServer } from './serve.mjs'
 */
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve, normalize, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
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
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mp4': 'video/mp4',
};

function parsePortArg(argv) {
  const i = argv.indexOf('--port');
  if (i !== -1 && argv[i + 1]) return Number(argv[i + 1]);
  const envPort = Number(process.env.PORT);
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 8943;
}

/**
 * @returns {Promise<{server: http.Server, port: number, host: string, url: string, close: () => Promise<void>}>}
 */
export async function startServer(port = 8943, host = '127.0.0.1') {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${host}`);
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === '/') pathname = '/index.html';

      // 防路径穿越：规范化后必须仍在 ROOT 内
      const filePath = normalize(join(ROOT, pathname));
      if (!filePath.startsWith(ROOT + '/') && filePath !== ROOT) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('403 Forbidden');
        return;
      }
      if (!existsSync(filePath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found: ' + pathname);
        return;
      }
      const st = await stat(filePath);
      if (st.isDirectory()) {
        const idx = join(filePath, 'index.html');
        if (existsSync(idx)) {
          return serveFile(idx, res);
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found (directory has no index.html)');
        return;
      }
      return serveFile(filePath, res);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500 Internal Server Error: ' + (err?.message || err));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, host, resolveListen);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  const url = `http://${host}:${actualPort}/`;

  return {
    server,
    port: actualPort,
    host,
    url,
    close: () => new Promise((resolveClose) => server.close(() => resolveClose())),
  };
}

async function serveFile(filePath, res) {
  const ext = filePath.slice(filePath.lastIndexOf('.'));
  const type = MIME[ext.toLowerCase()] || 'application/octet-stream';
  const body = await readFile(filePath);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    // 本地评测要求每次请求都可在瀑布中观测到；不做缓存协商
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// 直接运行时启动
const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const port = parsePortArg(process.argv);
  startServer(port).then((s) => {
    console.log(`LISTENING ${s.url} (root=${ROOT})`);
    const shutdown = () => {
      s.close().then(() => process.exit(0));
      setTimeout(() => process.exit(0), 1000).unref();
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }).catch((err) => {
    console.error('server failed:', err);
    process.exit(1);
  });
}
