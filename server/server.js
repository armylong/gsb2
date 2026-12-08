// Minimal local server for the subtitle proofreading page.
// No external dependencies: static files, two JSON endpoints, media with Range
// support, plus a "simulated network" switch used to reproduce slow loading and
// injected subtitle failures.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');
const dataDir = path.join(root, 'data');

const sim = {
  net: 'fast', // fast | slow
  faults: new Map(), // "course:lang" -> remaining injected failures
  faultNext: 0, // fail the next subtitle request, whichever language it is
};
const serverStart = Date.now();
const requestLog = [];
let requestSeq = 0;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function delayFor(kind) {
  if (sim.net !== 'slow') return 0;
  switch (kind) {
    case 'html': return 250;
    case 'js': return 320;
    case 'css': return 200;
    case 'api': return 550;
    case 'subtitle': return 950;
    case 'media': return 380;
    default: return 120;
  }
}

function classify(pathname) {
  if (pathname === '/' || pathname === '/index.html') return 'html';
  if (pathname.endsWith('.js') || pathname.endsWith('.mjs')) return 'js';
  if (pathname.endsWith('.css')) return 'css';
  if (pathname.startsWith('/api/')) return 'api';
  if (pathname.startsWith('/data/subtitles/')) return 'subtitle';
  if (pathname.startsWith('/media/')) return 'media';
  if (pathname.startsWith('/data/')) return 'api';
  return 'other';
}

function beginRequest(meta) {
  const entry = {
    seq: ++requestSeq,
    startMs: Date.now() - serverStart,
    status: 0,
    endMs: null,
    durationMs: null,
    ...meta,
  };
  requestLog.push(entry);
  if (requestLog.length > 800) requestLog.shift();
  return entry;
}

// Response completion is recorded on the response's own "finish" event so the
// log reports when the bytes actually left the server, not when the handler ran.
function beginRequestWithResponse(meta, res) {
  const entry = beginRequest(meta);
  if (res && typeof res.once === 'function') {
    res.once('finish', () => {
      entry.status = res.statusCode;
      entry.endMs = Date.now() - serverStart;
      entry.durationMs = entry.endMs - entry.startMs;
    });
  }
  return entry;
}

function endRequest(entry, status, extra = {}) {
  entry.status = status;
  Object.assign(entry, extra);
}

function jsonResponse(req, res, entry, status, payload, extra = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': MIME['.json'],
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    'X-Sim-Net': sim.net,
    'X-Request-Seq': String(entry.seq),
  });
  res.end(body);
  endRequest(entry, status, { bytes: Buffer.byteLength(body), ...extra });
}

function parseSubtitleKey(pathname) {
  const m = /^\/data\/subtitles\/([a-z0-9-]+)\/([a-z0-9-]+)\.json$/i.exec(pathname);
  return m ? `${m[1]}:${m[2]}` : null;
}

function takeFault(pathname) {
  const key = parseSubtitleKey(pathname);
  if (!key) return null;
  if (sim.faultNext > 0) {
    sim.faultNext -= 1;
    return 'faultNext';
  }
  const remaining = sim.faults.get(key) ?? 0;
  if (remaining > 0) {
    if (remaining === 1) sim.faults.delete(key);
    else sim.faults.set(key, remaining - 1);
    return key;
  }
  return null;
}

function safeFile(base, rel) {
  const p = path.join(base, rel);
  const normalized = path.relative(base, p);
  if (normalized.startsWith('..') || path.isAbsolute(normalized)) return null;
  return p;
}

function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d+)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : size - 1;
  if (start >= size || start > end) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

function serveFile(req, res, filePath, kind, entry) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Not found');
    endRequest(entry, 404, { bytes: 0, note: 'not found on disk' });
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Not found');
    endRequest(entry, 404, { bytes: 0, note: 'not a file' });
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const type = MIME[ext] ?? 'application/octet-stream';
  const baseHeaders = {
    'Content-Type': type,
    'Accept-Ranges': ext === '.mp4' ? 'bytes' : 'none',
    'Cache-Control': 'no-store',
    'X-Sim-Net': sim.net,
    'X-Request-Seq': String(entry.seq),
  };

  if (ext === '.mp4' && req.headers.range) {
    const range = parseRange(req.headers.range, stat.size);
    if (range === 'invalid' || range === 'unsatisfiable') {
      res.writeHead(416, { ...baseHeaders, 'Content-Range': `bytes */${stat.size}` });
      res.end();
      endRequest(entry, 416, { bytes: 0, range: req.headers.range });
      return;
    }
    const { start, end } = range;
    const length = end - start + 1;
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Content-Length': String(length),
    });
    if (req.method === 'HEAD') {
      res.end();
      endRequest(entry, 206, { bytes: 0, range: req.headers.range, total: stat.size });
      return;
    }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.pipe(res);
    stream.on('error', () => endRequest(entry, 500, { bytes: 0, note: 'stream error' }));
    endRequest(entry, 206, { bytes: length, range: req.headers.range, total: stat.size });
    return;
  }

  res.writeHead(200, { ...baseHeaders, 'Content-Length': String(stat.size) });
  if (req.method === 'HEAD') {
    res.end();
    endRequest(entry, 200, { bytes: 0, total: stat.size });
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.pipe(res);
  stream.on('error', () => endRequest(entry, 500, { bytes: 0, note: 'stream error' }));
  endRequest(entry, 200, { bytes: stat.size, total: stat.size });
}

function handleApiSim(req, res, searchParams) {
  if (searchParams.has('reset')) {
    sim.net = 'fast';
    sim.faults.clear();
    sim.faultNext = 0;
    requestLog.length = 0;
    requestSeq = 0;
  }
  const net = searchParams.get('net');
  if (net === 'fast' || net === 'slow') sim.net = net;
  const fault = searchParams.get('fault');
  if (fault) {
    const [course, lang] = fault.split(':');
    if (course && lang) sim.faults.set(`${course}:${lang}`, Number(searchParams.get('count') ?? 1) || 1);
  }
  if (searchParams.has('faultNext')) {
    sim.faultNext = Number(searchParams.get('faultNext') ?? 1) || 1;
  }
  const body = JSON.stringify({
    net: sim.net,
    faults: Object.fromEntries(sim.faults),
    faultNext: sim.faultNext,
  });
  res.writeHead(200, {
    'Content-Type': MIME['.json'],
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    'X-Sim-Net': sim.net,
  });
  res.end(body);
}

function handleCourses(req, res, entry) {
  const file = path.join(dataDir, 'courses.json');
  if (!fs.existsSync(file)) {
    jsonResponse(req, res, entry, 404, { error: 'courses.json missing' });
    return;
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME['.json'],
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
    'X-Sim-Net': sim.net,
    'X-Request-Seq': String(entry.seq),
  });
  res.end(body);
  endRequest(entry, 200, { bytes: body.length });
}

function handleSubtitles(req, res, pathname, entry) {
  const fault = takeFault(pathname);
  if (fault) {
    const body = JSON.stringify({ error: 'injected subtitle failure', path: pathname });
    res.writeHead(503, {
      'Content-Type': MIME['.json'],
      'Content-Length': String(Buffer.byteLength(body)),
      'Cache-Control': 'no-store',
      'X-Sim-Net': sim.net,
      'X-Sim-Fault': fault,
      'X-Request-Seq': String(entry.seq),
    });
    res.end(body);
    endRequest(entry, 503, { bytes: Buffer.byteLength(body), fault });
    return;
  }
  const file = safeFile(dataDir, pathname.replace(/^\/data\//, ''));
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Not found');
    endRequest(entry, 404, { bytes: 0, note: 'bad path' });
    return;
  }
  serveFile(req, res, file, 'subtitle', entry);
}

function withDelay(kind, fn) {
  const delay = delayFor(kind);
  if (delay <= 0) {
    fn();
    return 0;
  }
  setTimeout(fn, delay);
  return delay;
}

async function route(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/api/sim') {
    handleApiSim(req, res, url.searchParams);
    return;
  }

  const kind = classify(pathname);
  const entry = beginRequestWithResponse({
    method: req.method,
    path: pathname,
    kind,
    range: req.headers.range ?? null,
    net: sim.net,
  }, res);

  if (pathname === '/api/health') {
    jsonResponse(req, res, entry, 200, { ok: true });
    return;
  }

  if (pathname === '/api/server-log') {
    const payload = {
      net: sim.net,
      uptimeMs: Date.now() - serverStart,
      requests: requestLog.map((r) => ({ ...r })),
    };
    jsonResponse(req, res, entry, 200, payload);
    return;
  }

  if (pathname === '/api/courses') {
    entry.simDelayMs = withDelay('api', () => handleCourses(req, res, entry));
    return;
  }

  if (pathname.startsWith('/data/subtitles/')) {
    entry.simDelayMs = withDelay('subtitle', () => handleSubtitles(req, res, pathname, entry));
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204, { 'Cache-Control': 'no-store' });
    res.end();
    endRequest(entry, 204, { bytes: 0 });
    return;
  }

  const byExtension = pathname === '/'
    ? path.join(publicDir, 'index.html')
    : safeFile(publicDir, pathname.replace(/^\//, ''));
  const serveKind = pathname === '/' ? 'html' : kind;
  entry.simDelayMs = withDelay(serveKind, () => {
    if (!byExtension) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not found');
      endRequest(entry, 404, { bytes: 0, note: 'bad path' });
      return;
    }
    serveFile(req, res, byExtension, serveKind, entry);
  });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((err) => {
    console.error('[server]', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
    } else {
      res.destroy();
    }
  });
});

const port = Number(process.env.PORT ?? 8787);
server.listen(port, '127.0.0.1', () => {
  const actual = server.address().port;
  console.log(JSON.stringify({ event: 'server-ready', port: actual, net: sim.net }));
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
