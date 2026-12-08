// tools/server.mjs —— 本地可重放静态服务器
// - 根目录为 dist/，三个构建分别在 /baseline/ /split-bad/ /split-fixed/
// - 对延后 chunk（默认匹配 /parts-diagram.js$）施加固定延迟 SLOW_MS（默认 1600ms），
//   延迟由服务端确定性注入，不依赖浏览器节流，重复运行时间线一致。
// 用法：node tools/server.mjs [--port 8123] [--slow 1600]

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const DIST = path.join(ROOT, 'dist');

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseArgs(argv) {
  const args = { port: Number(process.env.PORT || 8123), slowMs: Number(process.env.SLOW_MS || 1600), quiet: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--port') args.port = Number(argv[++i]);
    else if (argv[i] === '--slow') args.slowMs = Number(argv[++i]);
    else if (argv[i] === '--quiet') args.quiet = true;
  }
  return args;
}

const INDEX_PAGE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>拆包样稿 · 构建索引</title>
<style>body{font-family:-apple-system,"PingFang SC",sans-serif;max-width:760px;margin:60px auto;padding:0 20px;color:#1f2937;line-height:1.8}
a{display:block;padding:14px 18px;margin:12px 0;border:1px solid #dbe2ec;border-radius:10px;text-decoration:none;color:#1d4ed8;background:#f8fafc}
a:hover{border-color:#93c5fd;background:#eff6ff}small{color:#64748b}</style></head>
<body><h1>工程说明页拆包对照 · 本地样稿</h1>
<p>慢资源规则：<code>/parts-diagram.js</code> 固定延迟 <b>__SLOW__ ms</b>（仅拆包构建存在该请求）。</p>
<a href="./baseline/index.html">① baseline 拆包前单包构建 <small>— 终态即时呈现，无中途闪动</small></a>
<a href="./split-bad/index.html">② split-bad 朴素拆包 <small>— 空挂载点 + 慢 chunk，加载完成时布局跳动</small></a>
<a href="./split-fixed/index.html">③ split-fixed 预留修复 <small>— 同拆分收益，骨架等高预留、慢时可读</small></a>
</body></html>`;

export async function startServer(options = {}) {
  const root = options.root || DIST;
  const port = options.port ?? 0;
  const slowMs = options.slowMs ?? 1600;
  const quiet = options.quiet ?? false;
  const slowPattern = options.slowPattern || /\/parts-diagram\.js($|\?)/;

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      let pathname = decodeURIComponent(u.pathname);

      if (pathname === '/' || pathname === '/index.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(INDEX_PAGE.replace('__SLOW__', String(slowMs)));
        return;
      }

      // 浏览器自动请求 favicon：返回 204，避免污染请求错误记录
      if (pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      // 去掉开头的 / 并防目录穿越
      const rel = pathname.replace(/^\/+/, '');
      const filePath = path.normalize(path.join(root, rel));
      if (!filePath.startsWith(path.normalize(root) + path.sep) && filePath !== path.normalize(root)) {
        res.writeHead(403); res.end('forbidden'); return;
      }
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`404 not found: ${pathname}`);
        return;
      }

      const isSlow = slowPattern.test(pathname);
      if (isSlow) await sleep(slowMs);

      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Length': data.length,
      });
      res.end(data);

      if (!quiet) {
        console.log(`[serve] ${req.method} ${pathname} ${data.length}B ${isSlow ? `+${slowMs}ms slow` : ''} ${Date.now() - started}ms`);
      }
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`server error: ${err.message}`);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });

  const actualPort = server.address().port;
  if (!quiet) console.log(`[serve] 根目录 ${root}\n[serve] 打开 http://127.0.0.1:${actualPort}/`);

  return {
    server,
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv);
  if (!existsSync(DIST)) {
    console.error('[serve] dist/ 不存在，请先运行 `npm run build` 或 `npm run replay`。');
    process.exit(1);
  }
  startServer(args).catch((err) => { console.error(err); process.exit(1); });
}
