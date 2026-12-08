import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';

const port = Number(process.argv[2] || 4180);
const root = path.resolve(process.cwd(), 'ledger');
const capturesRoot = path.resolve(process.cwd(), 'captures');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };

async function resolveFile(rel) {
  if (rel === '/') rel = '/public/index.html';
  const candidates = [
    path.join(root, rel),
    path.join(root, 'public', rel),
  ];
  if (rel.startsWith('/captures/')) candidates.push(path.join(capturesRoot, rel.slice('/captures/'.length)));
  for (const p of candidates) {
    try {
      if ((await fs.stat(p)).isFile()) return p;
    } catch {}
  }
  return null;
}

http.createServer(async (req, res) => {
  const rel = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = await resolveFile(rel);
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found');
    return;
  }
  const body = await fs.readFile(file);
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
}).listen(port, '127.0.0.1', () => console.log(`ledger on http://127.0.0.1:${port}/`));
