// 最小静态服务器：只服务 dist 目录，支持 gzip 内容协商。
// 用真实 HTTP 头而不是读文件猜，Chrome 引擎拿到的 transfer size 才可信。
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);

async function isDirectory(p) {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

export function startServer(distDirInput, port = 0) {
  const distDir = resolve(distDirInput); // 规范化，去掉尾部斜杠等
  const server = createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      // 去掉开头分隔符，避免 join 把绝对路径当成新根而丢掉 distDir；挡住路径穿越
      const safePath = normalize(urlPath).replace(/^[/\\]+/, '').replace(/^(\.\.[/\\])+/, '');
      let abs = join(distDir, safePath);
      if (abs !== distDir && !abs.startsWith(distDir + sep)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      if (safePath === '' || (await isDirectory(abs))) {
        abs = join(abs, 'index.html');
      }
      const buf = await readFile(abs);
      const ext = extname(abs).toLowerCase();
      const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream' };
      const acceptGzip = (req.headers['accept-encoding'] || '').includes('gzip');
      let body = buf;
      if (acceptGzip && COMPRESSIBLE.has(ext)) {
        body = gzipSync(buf, { level: 6 });
        headers['Content-Encoding'] = 'gzip';
      }
      // 自定义头：真实上线传输字节数（压缩后）与解压后字节数。
      // puppeteer 的 response.buffer() 会自动解压，拿不到线上传输大小，
      // 预算要的「压缩大小」从这里读。
      headers['X-Transfer-Bytes'] = String(body.length);
      headers['X-Uncompressed-Bytes'] = String(buf.length);
      headers['Cache-Control'] = 'no-cache';
      res.writeHead(200, headers);
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}
