// Small local web server for the replay sample.
//  - serves the built site (default dist/)
//  - `/stall/rules-<kind>.txt?ms=&bytes=&n=` streams a synthetic rule chunk
//    slowly, one small piece every `ms` milliseconds, so a slow *download*
//    can be reproduced locally without any network dependency
//  - `/assets/rules/*.rules` is served with no-store so the lazy-open is a
//    real request every time it is not cached in memory
//
// Usage: node scripts/server.js --dir dist [--port 8770]

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = parseArgs(process.argv.slice(2));
const dir = resolve(ROOT, args.dir || 'dist');
const port = Number(args.port || 8770);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.rules': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  try {
    if (url.pathname.startsWith('/stall/rules-')) {
      return await stallDownload(req, res, url);
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return await sendFile(res, join(dir, 'index.html'), { noStore: true });
    }
    if (url.pathname === '/favicon.ico') {
      res.writeHead(204, { 'cache-control': 'public, max-age=86400' });
      return res.end();
    }
    if (url.pathname.startsWith('/assets/rules/')) {
      return await sendFile(res, join(dir, url.pathname), { noStore: true });
    }
    return await sendFile(res, join(dir, url.pathname), { noStore: false });
  } catch (err) {
    if (!res.headersSent) res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`not found: ${url.pathname} (${err.message})`);
  }
});

async function sendFile(res, path, { noStore }) {
  const body = await readFile(path);
  const type = MIME[extname(path)] || 'application/octet-stream';
  res.writeHead(200, {
    'content-type': type,
    'cache-control': noStore ? 'no-store' : 'public, max-age=60',
    'content-length': body.length,
  });
  res.end(body);
}

/**
 * Streams `bytes` of rule-like text in ~1KB pieces, pausing `ms` between
 * pieces. No artificial server-side sleep between chunks other than the
 * stream itself, so the slow timing is visible as download time in Resource
 * Timing, not as a long task in the page.
 */
async function stallDownload(req, res, url) {
  const kind = url.pathname.replace('/stall/rules-', '').replace(/\.txt$/, '');
  const chunkMs = clamp(Number(url.searchParams.get('ms')) || 40, 5, 500);
  const totalBytes = clamp(Number(url.searchParams.get('bytes')) || 48_000, 1_000, 4_000_000);
  res.writeHead(200, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-stall-kind': kind,
  });
  if (req.method === 'HEAD') return res.end();
  const piece = 1024;
  let sent = 0;
  let seq = 0;
  while (sent < totalBytes) {
    if (res.destroyed) return;
    const n = Math.min(piece, totalBytes - sent);
    const line = `rule shade_${kind}_${seq} => ${seq % 7 === 0 ? 'hold' : 'continue'} # ${'x'.repeat(24)}\n`;
    const body = line.repeat(Math.max(1, Math.floor(n / line.length)));
    res.write(body);
    sent += n;
    seq += 1;
    await sleep(chunkMs);
  }
  res.end();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const val = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      out[key] = val;
    }
  }
  return out;
}

await stat(dir).catch(() => {
  throw new Error(`serve dir does not exist: ${dir} (run npm run build first)`);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`[shade-replay] http://127.0.0.1:${port}/  (${dir})`);
});
