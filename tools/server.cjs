#!/usr/bin/env node
// server.cjs —— 零依赖本地静态服务器（CommonJS，.cjs 后缀避免与 type:module 冲突）
// 用法：
//   node tools/server.cjs                默认 8127 端口，无延迟
//   node tools/server.cjs --port 9000
//   node tools/server.cjs --latency 300  每个资源响应额外延迟 300ms（模拟慢网，便于观察首交互空白）
//   node tools/server.cjs --latency js=400:svg=800   按扩展名分别设置
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
}
const PORT = Number(arg('port', process.env.PORT || 8127));
const latencySpec = arg('latency', '0');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function delayFor(file) {
  if (!latencySpec || latencySpec === '0') return 0;
  if (!latencySpec.includes('=')) return Number(latencySpec);
  const ext = path.extname(file).slice(1);
  for (const part of latencySpec.split(':')) {
    const [k, v] = part.split('=');
    if (k === ext || (k === 'js' && ext === 'js')) return Number(v);
  }
  return 0;
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let file = path.normalize(path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403); return res.end('forbidden');
  }
  fs.stat(file, (err, stat) => {
    if (err || stat.isDirectory()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('404 ' + urlPath);
    }
    const wait = delayFor(file);
    setTimeout(() => {
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'content-length': stat.size,
        'cache-control': 'no-store', // 保证冷开测试每次都真实回源
      });
      fs.createReadStream(file).pipe(res);
    }, wait);
  });
});

server.listen(PORT, () => {
  console.log(`纸桥示范本地服务器: http://localhost:${PORT}/  (延迟配置: ${latencySpec || '无'})`);
});
