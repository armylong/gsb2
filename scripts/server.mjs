import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

// Minimal static server for the two production builds.
//   /            -> dist/lean/index.html
//   /host/       -> dist/lean/host.html
//   /lean/...    -> dist/lean
//   /control/... -> dist/control
const ROOT = resolve('dist');
const PORT = Number(process.env.PORT) || 4810;

function redirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
};

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  let pathname = decodeURIComponent(url.pathname);
  let file;

  if (pathname === '/' || pathname === '/index.html') {
    file = join(ROOT, 'lean', 'index.html');
  } else if (pathname === '/host' || pathname === '/host/') {
    // Relative asset paths are resolved against the document URL, so the
    // directory form must point at the real file instead of copying it.
    redirect(res, '/host.html');
    return;
  } else if (pathname === '/host.html') {
    file = join(ROOT, 'lean', 'host.html');
  } else if (pathname.startsWith('/lean/')) {
    file = join(ROOT, 'lean', pathname.slice('/lean/'.length));
  } else if (pathname === '/control' || pathname === '/control/') {
    redirect(res, '/control/index.html');
    return;
  } else if (pathname === '/control/index.html') {
    file = join(ROOT, 'control', 'index.html');
  } else if (pathname === '/control/host' || pathname === '/control/host/') {
    redirect(res, '/control/host.html');
    return;
  } else if (pathname === '/control/host.html') {
    file = join(ROOT, 'control', 'host.html');
  } else if (pathname.startsWith('/control/')) {
    file = join(ROOT, 'control', pathname.slice('/control/'.length));
  } else {
    // Host/visitor share the asset root of the lean build.
    file = join(ROOT, 'lean', normalize(pathname).replace(/^([/\\])+/, ''));
  }

  const resolved = resolve(file);
  if (!resolved.startsWith(ROOT) || !existsSync(resolved) || statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }

  const stat = statSync(resolved);
  const type = TYPES[extname(resolved)] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'content-length': stat.size,
    'cache-control': 'no-store',
  };

  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    res.end();
    return;
  }
  res.writeHead(200, headers);
  createReadStream(resolved).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`gallery stage server: http://127.0.0.1:${PORT}/`);
});
