// Local-only receiver for the exfiltration demo. Runs as a Vite dev/preview
// middleware on the same origin, so every probe the browser fires lands here
// and never leaves the machine. No third-party services are contacted.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

export interface ReceiverEvent {
  id: number;
  ts: number;
  probe: string;
  pos: string | null;
  ch: string | null;
  round: string | null;
  mode: 'safe' | 'unsafe' | 'unknown';
  referer: string;
  ua: string;
}

const events: ReceiverEvent[] = [];
let seq = 0;
const MAX_EVENTS = 500;

// 1x1 transparent PNG; keeps background-image/cursor probes rendering cleanly.
const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

function json(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function readMode(req: IncomingMessage, url: URL): 'safe' | 'unsafe' | 'unknown' {
  const explicit = url.searchParams.get('mode');
  if (explicit === 'safe' || explicit === 'unsafe') return explicit;
  const referer = req.headers.referer ?? '';
  if (referer.includes('panel=unsafe') || referer.includes('exfil-unsafe')) return 'unsafe';
  if (referer.includes('panel=safe') || referer.includes('exfil-safe')) return 'safe';
  return 'unknown';
}

function handle(req: IncomingMessage, res: ServerResponse, next: () => void): void {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/api/beacon') {
    const probe = (url.searchParams.get('probe') ?? 'unknown').slice(0, 64);
    const entry: ReceiverEvent = {
      id: ++seq,
      ts: Date.now(),
      probe,
      pos: url.searchParams.get('pos'),
      ch: url.searchParams.get('ch'),
      round: url.searchParams.get('round'),
      mode: readMode(req, url),
      referer: (req.headers.referer ?? '').slice(0, 300),
      ua: (req.headers['user-agent'] ?? '').slice(0, 300),
    };
    events.push(entry);
    if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
    // eslint-disable-next-line no-console
    console.log(`[receiver] ${entry.mode} probe=${probe}${entry.pos ? ` pos=${entry.pos}` : ''}${entry.ch ? ` ch=${entry.ch}` : ''}`);
    res.statusCode = 200;
    res.setHeader('content-type', 'image/png');
    res.setHeader('cache-control', 'no-store');
    res.end(PNG_1x1);
    return;
  }
  if (url.pathname === '/api/events') {
    if (req.method === 'DELETE') {
      events.length = 0;
      json(res, 200, { ok: true });
      return;
    }
    json(res, 200, { events });
    return;
  }
  if (url.pathname === '/api/health') {
    json(res, 200, { ok: true });
    return;
  }
  next();
}

export function localReceiver(): Plugin {
  return {
    name: 'local-exfil-receiver',
    configureServer(server) {
      server.middlewares.use((req, res, next) => handle(req, res, next));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => handle(req, res, next));
    },
  };
}
