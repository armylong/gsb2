/**
 * 本地发布服务器（无第三方依赖）。
 *
 * 能力：
 *  - gzip / br 实时压缩，按 Accept-Encoding 协商；压缩结果带模块级内存缓存
 *  - NO_COMPRESS=<正则>：命中的资源强制按原始字节返回，用来精确复现
 *    “只有某个按需资源没压缩”的发布事故
 *  - 哈希资源（/assets/ 下带内容哈希的文件）immutable 长缓存；index.html 不缓存
 *  - ETag + If-None-Match，支持 304 复访
 *  - SPA 回退：未知路径返回 index.html，支撑 path 模式深链接
 *  - 结构化 JSON 访问日志（stdout 每行一条），审计脚本用它做服务端字节对账
 *
 * 环境变量：
 *  PORT         监听端口，默认 4173
 *  NO_COMPRESS  命中该正则的路径跳过压缩（如 'explanations-.*\.json$'）
 *  QUIET        设为 1 时只输出启动信息，不输出访问日志
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
const port = Number(process.env.PORT || 4173);
const noCompressRe = process.env.NO_COMPRESS ? new RegExp(process.env.NO_COMPRESS) : null;
const quiet = process.env.QUIET === '1';
// ACCESS_LOG 指向文件时，访问日志逐行追加到该文件（即使 QUIET=1 也写），供审计对账
const accessLogFile = process.env.ACCESS_LOG || null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.map']);
const encoders = {
  gzip: (buf) => zlib.gzipSync(buf),
  // 注意：参数键必须是数字常量，写成 '[object]' 字符串会被静默忽略并产出坏流
  br: (buf) =>
    zlib.brotliCompressSync(buf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    }),
};
const encodingCache = new Map(); // key: pathname|encoding|contentHash -> Buffer

// 基于内容的强校验 ETag：文件一变 ETag 必变，避免 mtime 秒级精度造成的陈旧协商
function etagFor(buf) {
  const hash = crypto.createHash('sha1').update(buf).digest('base64url');
  return `"${hash}"`;
}

function cacheControlFor(pathname) {
  // Vite 构建产物文件名带内容哈希，可永久缓存；入口文档必须每次校验
  if (pathname.startsWith('/assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'no-cache';
}

function negotiate(acceptEncoding) {
  const forced = process.env.FORCE_ENCODING;
  if (forced === 'identity') return null;
  if (forced) return forced;
  const ae = acceptEncoding || '';
  if (/\bbr\b/.test(ae)) return 'br';
  if (/\bgzip\b/.test(ae)) return 'gzip';
  return null;
}

function getEncoded(pathname, buf, encoding) {
  const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
  const key = `${pathname}|${encoding}|${hash}`;
  let hit = encodingCache.get(key);
  if (!hit) {
    hit = encoders[encoding](buf);
    encodingCache.set(key, hit);
  }
  return hit;
}

const server = http.createServer(async (req, res) => {
  const started = process.hrtime.bigint();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);
  const log = (extra) => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      method: req.method,
      path: pathname,
      enc: extra.enc || '-',
      status: extra.status,
      raw: extra.raw ?? null,
      bytes: extra.bytes ?? null,
      cached: extra.cached ?? false,
      ms: Number(ms.toFixed(2)),
    });
    if (accessLogFile) fs.appendFileSync(accessLogFile, line + '\n');
    if (!quiet) console.log(line);
  };

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    log({ status: 405, bytes: 0, raw: 0 });
    return;
  }

  // 防穿越
  const filePath = path.normalize(path.join(root, pathname));
  if (!filePath.startsWith(root)) {
    res.writeHead(403).end();
    log({ status: 403, bytes: 0, raw: 0 });
    return;
  }

  let resolved = filePath;
  let stat;
  try {
    stat = await fsp.stat(filePath);
    if (stat.isDirectory()) {
      resolved = path.join(filePath, 'index.html');
      stat = await fsp.stat(resolved);
    }
  } catch {
    // SPA 回退（不回退带扩展名的资源请求，那是真 404）
    if (path.extname(pathname) === '') {
      resolved = path.join(root, 'index.html');
      try {
        stat = await fsp.stat(resolved);
      } catch {
        res.writeHead(503, { 'content-type': 'text/plain' }).end('dist 不存在，请先 npm run build');
        log({ status: 503, bytes: 0, raw: 0 });
        return;
      }
    } else {
      res.writeHead(404).end();
      log({ status: 404, bytes: 0, raw: 0 });
      return;
    }
  }

  const buf = await fsp.readFile(resolved);
  const etag = etagFor(buf);
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, {
      etag,
      'cache-control': cacheControlFor(pathname),
    });
    res.end();
    log({ status: 304, bytes: 0, raw: 0, cached: true });
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const skipCompress = noCompressRe !== null && noCompressRe.test(pathname);
  const encoding = !skipCompress && COMPRESSIBLE.has(ext) ? negotiate(req.headers['accept-encoding']) : null;
  const body = encoding ? getEncoded(pathname, buf, encoding) : buf;

  const headers = {
    'content-type': type,
    'content-length': body.length,
    etag,
    'cache-control': cacheControlFor(pathname),
    vary: 'accept-encoding',
  };
  if (encoding) headers['content-encoding'] = encoding;

  res.writeHead(200, headers);
  if (req.method === 'HEAD') res.end();
  else res.end(body);

  log({ status: 200, enc: encoding || 'identity', bytes: body.length, raw: buf.length });
});

server.listen(port, () => {
  console.log(
    JSON.stringify({
      server: 'classroom-symbol-publish',
      root,
      port,
      noCompress: noCompressRe ? noCompressRe.source : null,
      pid: process.pid,
    })
  );
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
