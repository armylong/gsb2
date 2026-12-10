#!/usr/bin/env node
/**
 * 模拟“跨源恶意站点”的极简静态服务器（仅用于本地安全演示）。
 *
 * 主应用运行在 http://localhost:4173（或 5173），
 * 本服务器运行在另一个端口（默认 4179），从而构成真实的跨源（cross-origin）
 * 主子窗体通信场景：attacker.html 会向 opener / parent 发送伪造内容的 postMessage。
 *
 * 用法: node scripts/attacker-server.mjs [port] [rootDir]
 *   port    默认 4179
 *   rootDir 默认 public（也可传 dist）
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');
const port = Number(process.argv[2] ?? 4179);
const rootArg = process.argv[3] ?? 'public';
const root = path.isAbsolute(rootArg) ? rootArg : path.resolve(repoRoot, rootArg);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function safeResolve(urlPath) {
  let rel = decodeURIComponent((urlPath.split('?')[0] ?? '/'));
  if (rel === '/' || rel === '') rel = '/attacker.html';
  const resolved = path.normalize(path.join(root, rel));
  if (!resolved.startsWith(root)) return null; // 防路径穿越
  return resolved;
}

const server = http.createServer(async (req, res) => {
  try {
    const file = safeResolve(req.url ?? '/');
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + (req.url ?? ''));
      return;
    }
    const buf = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      // 明确这是演示用攻击者站点，避免任何缓存/嵌入歧义
      'x-attacker-demo': 'freshmart-esl-security-lab',
    });
    res.end(buf);
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('500: ' + String(err));
  }
});

server.listen(port, () => {
  console.log(`[attacker-server] 模拟跨源恶意站点已启动: http://localhost:${port}/attacker.html`);
  console.log(`[attacker-server] 静态根目录: ${root}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
