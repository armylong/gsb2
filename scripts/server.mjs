#!/usr/bin/env node
/**
 * 本地静态服务器，带三个复核测试需要的能力：
 *  1. HTTP Range 分片（音频只按请求字节下发）；
 *  2. 可配置下行带宽与往返延迟（默认 2 Mbps + 120ms，用 --bandwidth/--latency 调整）；
 *  3. 控制面：
 *       GET  /__stats            累计传输字节 / 请求数（含重复下载）
 *       POST /__stats/reset      清零
 *       POST /__offline          模拟断线（音频请求挂起直到恢复，已缓存分片不受影响）
 *       POST /__online           恢复
 *
 * 用法：node scripts/server.mjs [--root dist|public] [--port 5173] [--bandwidth 2000000] [--latency 0.12]
 */
import { createServer } from 'node:http';
import { stat, readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const args = parseArgs(process.argv.slice(2));
const PORT = Number(args.port ?? process.env.PORT ?? 5173);
const ROOT = resolve(process.cwd(), args.root ?? 'dist');
const BANDWIDTH = Number(args.bandwidth ?? process.env.BW ?? 2_000_000); // bit/s
const LATENCY = Number(args.latency ?? process.env.LAT ?? 0.12); // s，每请求一次 RTT

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.map': 'application/json; charset=utf-8',
};

const stats = { bytes: 0, requests: 0, rangeRequests: 0, startedAt: new Date().toISOString() };
let offline = false;
const waiters = [];

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) out[argv[i].replace(/^--/, '')] = argv[i + 1];
  return out;
}

function safeJoin(urlPath) {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const clean = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  const full = join(ROOT, clean);
  if (!full.startsWith(ROOT)) return null;
  return full;
}

function waitForOnline() {
  if (!offline) return Promise.resolve();
  return new Promise((res) => waiters.push(res));
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = req.url ?? '/';

  if (url.startsWith('/__stats/reset')) {
    stats.bytes = 0;
    stats.requests = 0;
    stats.rangeRequests = 0;
    return sendJson(res, 200, { ok: true, stats });
  }
  if (url.startsWith('/__stats')) {
    return sendJson(res, 200, {
      ...stats,
      offline,
      bandwidthBitsPerSec: BANDWIDTH,
      latencySec: LATENCY,
    });
  }
  if (url.startsWith('/__offline')) {
    offline = true;
    return sendJson(res, 200, { ok: true, offline });
  }
  if (url.startsWith('/__online')) {
    offline = false;
    const pending = waiters.splice(0);
    for (const w of pending) w();
    return sendJson(res, 200, { ok: true, offline });
  }

  await waitForOnline();

  let filePath = safeJoin(url);
  if (!filePath) return sendJson(res, 403, { error: 'forbidden' });
  try {
    let info = await stat(filePath);
    if (info.isDirectory()) {
      filePath = join(filePath, 'index.html');
      info = await stat(filePath);
    }

    // 模拟 RTT：每个请求先等一个 LATENCY
    await delay(LATENCY * 1000);
    await waitForOnline();

    stats.requests += 1;
    const total = info.size;
    const range = req.headers.range;
    let start = 0;
    let end = total - 1;
    let isRange = false;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        start = m[1] === '' ? total - Number(m[2]) : Number(m[1]);
        end = m[2] === '' || m[1] === '' ? end : Number(m[2]);
        end = Math.min(end, total - 1);
        isRange = true;
        stats.rangeRequests += 1;
      }
    }
    const length = end - start + 1;
    res.writeHead(isRange ? 206 : 200, {
      'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
      'content-length': length,
      'accept-ranges': 'bytes',
      ...(isRange ? { 'content-range': `bytes ${start}-${end}/${total}` } : {}),
      'cache-control': 'no-store',
    });

    const data = await readFile(filePath);
    const slice = data.subarray(start, end + 1);
    stats.bytes += slice.length;
    // 模拟带宽：按 16KB 令牌块节流
    const chunkBytes = Math.max(1024, Math.floor((BANDWIDTH / 8) * 0.05)); // 50ms 的量
    let offset = 0;
    const pump = () => {
      if (offline) {
        waiters.push(() => pump());
        return;
      }
      if (offset >= slice.length) {
        res.end();
        return;
      }
      const piece = slice.subarray(offset, offset + chunkBytes);
      offset += piece.length;
      res.write(Buffer.from(piece));
      const waitMs = (piece.length * 8 * 1000) / BANDWIDTH;
      setTimeout(pump, waitMs);
    };
    pump();
  } catch (err) {
    if (err.code === 'ENOENT') return sendJson(res, 404, { error: 'not found', path: url });
    sendJson(res, 500, { error: String(err?.message ?? err) });
  }
});

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

server.listen(PORT, () => {
  console.log(
    `静态服务: http://127.0.0.1:${PORT} (root=${ROOT}, ${(BANDWIDTH / 1e6).toFixed(1)}Mbps, RTT=${(LATENCY * 1000).toFixed(0)}ms)`,
  );
  console.log('控制面: GET /__stats · POST /__stats/reset · POST /__offline · POST /__online');
});
