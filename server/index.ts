import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import type { DutyNote } from '../shared/types.ts';
import {
  DATA_VERSION,
  historyFor,
  historyWindow,
  readingAt,
  seedNotes,
  stationById,
  stationsResponse,
} from './data.ts';


// ---------------------------------------------------------------------------
// Fixed slow-link profile
// ---------------------------------------------------------------------------
// Both API and static assets travel through the same profile, so a real browser
// measures the same link a field laptop on a poor connection would see. Set
// LINK_LATENCY_MS=0 LINK_BPS=0 for a fast local run.
const LINK_LATENCY_MS = Number(process.env.LINK_LATENCY_MS ?? 250);
const LINK_BPS = Number(process.env.LINK_BPS ?? 187_500); // bytes/s per response
const THROTTLE_CHUNK_BYTES = 4096;
const PORT = Number(process.env.PORT ?? 4173);
const API_ONLY = process.env.API_ONLY === '1';
// Deterministic submit latency for functional browser tests (0 in production).
const SUBMIT_DELAY_MS = Number(process.env.SUBMIT_DELAY_MS ?? 0);

if (!Number.isFinite(LINK_LATENCY_MS) || LINK_LATENCY_MS < 0) {
  throw new Error('LINK_LATENCY_MS must be a non-negative number');
}
if (!Number.isFinite(LINK_BPS) || LINK_BPS < 0) {
  throw new Error('LINK_BPS must be a non-negative number');
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

if (API_ONLY) {
  app.use((_req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', 'http://localhost:5173');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
    next();
  });
  app.options('*', (_req, res) => res.status(204).end());
}

// ---------------------------------------------------------------------------
// Throttled, compressed bodies
// ---------------------------------------------------------------------------
const COMPRESSIBLE = /json|javascript|css|html|svg|text/;

interface DeliverOptions {
  status?: number;
  mime: string;
  cacheControl?: string;
  extraHeaders?: Record<string, string>;
  /** Skip the simulated link (used only for internal diagnostics). */
  bypassLink?: boolean;
}

function deliver(
  req: Request,
  res: Response,
  body: Buffer | string,
  options: DeliverOptions,
): void {
  const { status = 200, mime, cacheControl = 'no-store', extraHeaders = {}, bypassLink } = options;
  let payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const acceptsGzip = String(req.headers['accept-encoding'] ?? '').includes('gzip');
  if (acceptsGzip && COMPRESSIBLE.test(mime) && payload.length > 1024) {
    payload = zlib.gzipSync(payload, { level: 6 });
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
  }
  res.statusCode = status;
  res.setHeader('Content-Type', mime);
  res.setHeader('Content-Length', String(payload.length));
  res.setHeader('Cache-Control', cacheControl);
  for (const [key, value] of Object.entries(extraHeaders)) res.setHeader(key, value);

  if (bypassLink || (LINK_LATENCY_MS === 0 && LINK_BPS === 0)) {
    res.end(payload);
    return;
  }

  let offset = 0;
  let timer: NodeJS.Timeout | null = null;
  const bytesPerChunk =
    LINK_BPS > 0 ? Math.min(THROTTLE_CHUNK_BYTES, Math.max(256, Math.ceil(LINK_BPS / 20))) : payload.length;
  const intervalMs = LINK_BPS > 0 ? Math.max(5, Math.round((bytesPerChunk / LINK_BPS) * 1000)) : 0;

  const cleanup = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  res.once('close', cleanup);

  const stream = () => {
    if (res.writableEnded || res.destroyed) {
      cleanup();
      return;
    }
    if (offset >= payload.length) {
      cleanup();
      res.end();
      return;
    }
    const end = Math.min(payload.length, offset + bytesPerChunk);
    res.write(payload.subarray(offset, end));
    offset = end;
    if (offset >= payload.length) {
      cleanup();
      res.end();
      return;
    }
    timer = setTimeout(stream, intervalMs);
  };

  timer = setTimeout(stream, LINK_LATENCY_MS);
}

function sendJson(req: Request, res: Response, value: unknown, status = 200): void {
  deliver(req, res, JSON.stringify(value), {
    status,
    mime: 'application/json; charset=utf-8',
    cacheControl: 'no-store',
    extraHeaders: { 'X-Data-Version': DATA_VERSION },
  });
}

function fail(req: Request, res: Response, status: number, error: string): void {
  sendJson(req, res, { error }, status);
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
const noteStore = new Map<string, DutyNote[]>();
const submissionSeen = new Map<string, { stationId: string; note: DutyNote }>();

function notesFor(stationId: string): DutyNote[] {
  let notes = noteStore.get(stationId);
  if (!notes) {
    const station = stationById(stationId);
    notes = station ? seedNotes(station, Date.now()) : [];
    noteStore.set(stationId, notes);
  }
  return notes;
}

app.get('/api/bootstrap', (req, res) => {
  const now = Date.now();
  const inventory = stationsResponse();
  sendJson(req, res, {
    ...inventory,
    readings: inventory.stations.map((station) => readingAt(station, now)),
  });
});

app.get('/api/stations', (req, res) => {
  sendJson(req, res, stationsResponse());
});

app.get('/api/stations/:stationId/reading', (req, res) => {
  const station = stationById(req.params.stationId);
  if (!station) return fail(req, res, 404, 'station_not_found');
  sendJson(req, res, readingAt(station, Date.now()));
});

app.get('/api/stations/:stationId/notes', (req, res) => {
  const station = stationById(req.params.stationId);
  if (!station) return fail(req, res, 404, 'station_not_found');
  sendJson(req, res, {
    stationId: station.id,
    notes: notesFor(station.id),
    dataVersion: DATA_VERSION,
  });
});

app.post('/api/stations/:stationId/notes', (req, res) => {
  const station = stationById(req.params.stationId);
  if (!station) return fail(req, res, 404, 'station_not_found');
  const respond = () => submitNote(req, res, station.id);
  if (SUBMIT_DELAY_MS > 0) setTimeout(respond, SUBMIT_DELAY_MS);
  else respond();
});

function submitNote(req: Request, res: Response, stationId: string): void {
  const station = stationById(stationId);
  if (!station) return fail(req, res, 404, 'station_not_found');
  const body = req.body as { requestId?: unknown; text?: unknown; author?: unknown };
  const requestId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const author = typeof body.author === 'string' ? body.author.trim().slice(0, 40) : '本机值班员';
  if (!requestId || requestId.length > 120) return fail(req, res, 400, 'invalid_request_id');
  if (!text || text.length > 500) return fail(req, res, 400, 'invalid_text');

  const seen = submissionSeen.get(`${station.id}:${requestId}`);
  if (seen) {
    sendJson(req, res, { requestId, note: seen.note, duplicate: true });
    return;
  }

  const note: DutyNote = {
    id: `${station.id}-local-${requestId}`,
    stationId: station.id,
    text,
    author,
    createdAt: Date.now(),
    source: 'local',
  };
  const notes = notesFor(station.id);
  notes.unshift(note);
  if (notes.length > 200) notes.length = 200;
  submissionSeen.set(`${station.id}:${requestId}`, { stationId: station.id, note });
  if (submissionSeen.size > 5_000) {
    const oldest = submissionSeen.keys().next().value;
    if (oldest) submissionSeen.delete(oldest);
  }
  sendJson(req, res, { requestId, note, duplicate: false });
}

app.get('/api/stations/:stationId/history', (req, res) => {
  const station = stationById(req.params.stationId);
  if (!station) return fail(req, res, 404, 'station_not_found');
  const payload = historyFor(station, Date.now(), historyWindow(Date.now()));
  sendJson(req, res, payload);
});

// Health probe for the test runner; no fault injection is exposed to the app. The browser
// test suite uses request interception instead; this endpoint keeps the server
// honest if someone wants a cURL-level unavailable-data check.
app.get('/api/_health', (req, res) => {
  sendJson(req, res, { ok: true, dataVersion: DATA_VERSION, ports: PORT });
});

// ---------------------------------------------------------------------------
// Production static files, served through the same slow link
// ---------------------------------------------------------------------------
const distDir = path.resolve(process.cwd(), 'dist');
const ASSET_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

if (!API_ONLY) {
  app.get(/^\/(?!api\/).*/, (req, res) => {
    const requested = req.path === '/' ? '/index.html' : req.path;
    const safe = path.normalize(requested).replace(/^\.\.?\//, '');
    let filePath = path.join(distDir, safe);
    if (!filePath.startsWith(distDir)) return fail(req, res, 403, 'forbidden');
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      // SPA fallback only for navigation requests, never for missing assets.
      if (req.path.startsWith('/assets/')) return fail(req, res, 404, 'asset_not_found');
      filePath = path.join(distDir, 'index.html');
    }
    if (!fs.existsSync(filePath)) {
      return fail(req, res, 503, 'build_missing');
    }
    const ext = path.extname(filePath);
    const mime = ASSET_TYPES[ext] ?? 'application/octet-stream';
    const isHashed = /^\/assets\//.test(req.path);
    const body = fs.readFileSync(filePath);
    const etag = `"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`;
    if (req.headers['if-none-match'] === etag) {
      res.status(304).end();
      return;
    }
    deliver(req, res, body, {
      mime,
      cacheControl: isHashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      extraHeaders: { ETag: etag },
    });
  });
}

app.use('/api', (req, res) => fail(req, res, 404, 'not_found'));

const server = app.listen(PORT, () => {
  const mode = API_ONLY ? 'api-only' : 'workbench';
  console.log(
    `[inspection-workbench] ${mode} server on http://localhost:${PORT} · link ${LINK_LATENCY_MS}ms @ ${LINK_BPS}B/s · data ${DATA_VERSION}`,
  );
});

function shutdown() {
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
