#!/usr/bin/env node
/**
 * Local origin for the priority drill.
 *
 *   /eager/    plan A - one key figure buried under a preload-everything bundle
 *   /priority/ plan B - key figure first, high-res plate only on demand
 *   /harness/  the drill console UI
 *   /records/  measurement output written by harness/run.mjs
 *   /demo/...  shared source assets (not linked by either entry)
 *
 * Every response is `Cache-Control: no-store` so back-to-back comparisons
 * never read warm caches by accident.
 *
 * Usage: node server/serve.mjs [--port 8787] [--host 127.0.0.1]
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const PORT = Number(arg('port', '8787'));
const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/** Spawn a child process and resolve with its exit code and captured output. */
function runChild(cmd, argv, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, {
      cwd: ROOT,
      env: { ...process.env, CHROME_BIN: process.env.CHROME_BIN || DEFAULT_CHROME },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
const HOST = arg('host', '127.0.0.1');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function methodNotAllowed(res, allow) {
  res.writeHead(405, { Allow: allow });
  res.end('method not allowed');
}

async function sendFile(res, filePath, req) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`not found: ${req.url}`);
    return;
  }
  if (stat.isDirectory()) {
    filePath = path.join(filePath, 'index.html');
    try {
      stat = await fsp.stat(filePath);
    } catch {
      res.writeHead(404);
      res.end('not found');
      return;
    }
  }
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

const MOUNTS = {
  '/eager/': { dir: path.join(ROOT, 'demo', 'eager'), index: 'index.html' },
  '/priority/': { dir: path.join(ROOT, 'demo', 'priority'), index: 'index.html' },
  '/harness/': { dir: path.join(ROOT, 'harness'), index: 'console.html' },
  '/records/': { dir: path.join(ROOT, 'records'), index: null },
  '/demo/': { dir: path.join(ROOT, 'demo'), index: null },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const pathname = decodeURIComponent(url.pathname);

  if (pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, entries: ['/eager/', '/priority/'], console: '/harness/' }));
    return;
  }

  // The drill console's "run again" button: re-measure in real Chrome.
  if (pathname === '/api/rerun') {
    if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', async () => {
      let payload = {};
      try { payload = JSON.parse(body || '{}'); } catch {}
      const argv = [path.join(ROOT, 'harness', 'run.mjs'), '--portless'];
      if (payload.preset) argv.push('--preset', String(payload.preset));
      if (payload.path) argv.push('--path', String(payload.path));
      if (payload.entry) {
        const entries = String(payload.entry).split(',').filter(Boolean);
        if (entries.length === 1) argv.push('--entry', entries[0]);
      }
      let runResult;
      try {
        // Async spawn: the harness fetches from this same server, so the
        // event loop must stay free while it runs.
        runResult = await runChild(process.execPath, argv, 240000);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: err.message, stdout: '', stderr: '' }));
        return;
      }
      let analyzeResult;
      try {
        analyzeResult = await runChild(process.execPath, [path.join(ROOT, 'harness', 'analyze.mjs')], 60000);
      } catch (err) {
        analyzeResult = { code: 1, stdout: '', stderr: err.message };
      }
      const ok = runResult.code === 0 && analyzeResult.code === 0;
      res.writeHead(ok ? 200 : 500, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({
        ok,
        stdout: (runResult.stdout || '').slice(-8000),
        stderr: ((runResult.stderr || '') + (analyzeResult.stderr || '')).slice(-2000),
        error: ok ? null : `harness exited ${runResult.code}, analyze exited ${analyzeResult.code}`,
      }));
    });
    return;
  }

  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(302, { Location: '/harness/' });
    res.end();
    return;
  }

  let mount = null;
  let rel = null;
  for (const [prefix, spec] of Object.entries(MOUNTS)) {
    if (pathname === prefix.slice(0, -1) || pathname.startsWith(prefix)) {
      mount = spec;
      rel = pathname.slice(prefix.length);
      break;
    }
  }
  if (mount === null) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(`not found: ${req.url}`);
    return;
  }
  if (pathname.endsWith('/')) {
    if (!mount.index) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    rel = mount.index;
  }
  if (rel.includes('..')) {
    res.writeHead(400);
    res.end('bad path');
    return;
  }
  return sendFile(res, path.join(mount.dir, rel || mount.index || ''), req);
});

server.listen(PORT, HOST, () => {
  const base = `http://${HOST}:${PORT}`;
  console.log(`priority-drill server listening on ${base}`);
  console.log(`  plan A  ${base}/eager/`);
  console.log(`  plan B  ${base}/priority/`);
  console.log(`  console ${base}/harness/`);
});
