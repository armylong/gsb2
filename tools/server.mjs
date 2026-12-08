// 本地静态服务器：模拟真实的指纹化缓存策略
//   /assets/* 带内容哈希 → Cache-Control: public, max-age=31536000, immutable
//   HTML 等无指纹文件 → Cache-Control: no-cache（每次带 ETag 重新验证，未变返回 304）
// 站点根目录是软链 releases/current；发布切换会重建软链，因此每请求 realpath 一次，
// 避免进程缓存住被替换前的旧 inode。
import { createServer } from 'node:http';
import { stat, readFile, realpath, rm, symlink, appendFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, extname, join, normalize, resolve } from 'node:path';

const PORT = Number(process.env.PORT ?? 8123);
const ROOT_LINK = resolve(process.env.SERVE_ROOT ?? 'releases/current');
const RELEASES_DIR = resolve(ROOT_LINK, '..');
// 访问日志：304/200 的服务器侧事实，供报告与 CDP 判定交叉校验（不只靠浏览器单方说法）
const ACCESS_LOG = process.env.ACCESS_LOG ?? join(RELEASES_DIR, 'server-access.ndjson');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function etag(buf) {
  return '"' + createHash('sha1').update(buf).digest('base64url') + '"';
}

async function resolveFile(urlPath, root) {
  const clean = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  const abs = join(root, clean);
  try {
    const st = await stat(abs);
    return st.isDirectory() ? join(abs, 'index.html') : abs;
  } catch {
    return null;
  }
}

const server = createServer(async (req, res) => {
  let ROOT;
  try {
    ROOT = await realpath(ROOT_LINK);
  } catch {
    res.statusCode = 503;
    res.end('site root missing');
    return;
  }

  // 编排/报告用：当前发布的是哪个版本（解析软链）
  if (req.url === '/__version') {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ root: ROOT_LINK, real: ROOT, version: basename(ROOT) }));
    return;
  }

  // 受控发布：仅允许切到 releases/ 下的 vN 目录（本地演示端点，绑定 127.0.0.1）
  if (req.url.startsWith('/__publish?')) {
    const version = new URL(req.url, 'http://x').searchParams.get('v') ?? '';
    if (!/^v\d+$/.test(version)) {
      res.statusCode = 400;
      res.end('bad version');
      return;
    }
    const target = join(RELEASES_DIR, version);
    const targetStat = await stat(target).catch(() => null);
    if (!targetStat?.isDirectory()) {
      res.statusCode = 404;
      res.end('unknown version');
      return;
    }
    await rm(ROOT_LINK, { recursive: true, force: true });
    await symlink(target, ROOT_LINK, 'dir');
    const real = await realpath(ROOT_LINK);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ published: version, real }));
    console.log(`[server] 发布切换 → ${version} (${real})`);
    return;
  }

  const abs = await resolveFile(req.url.split('?')[0], ROOT);
  if (!abs) {
    res.statusCode = 404;
    res.end('not found');
    return;
  }

  const buf = await readFile(abs);
  const tag = etag(buf);
  res.setHeader('ETag', tag);
  res.setHeader('X-Server-File', abs.replace(ROOT, ''));

  const isFingerprinted = abs.startsWith(join(ROOT, 'assets') + '/');
  if (isFingerprinted) {
    // 哈希即版本：永不重新验证
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else {
    // HTML / 无指纹文件：每次回访都协商
    res.setHeader('Cache-Control', 'no-cache');
  }

  if (req.headers['if-none-match'] === tag) {
    res.statusCode = 304;
    res.end();
    await appendFile(
      ACCESS_LOG,
      JSON.stringify({
        ts: new Date().toISOString(),
        method: req.method,
        url: req.url,
        status: 304,
        conditional: true,
      }) + '\n',
    ).catch(() => {});
    return;
  }

  res.setHeader('Content-Type', MIME[extname(abs)] ?? 'application/octet-stream');
  res.statusCode = 200;
  res.end(buf);
  if (!isFingerprinted) {
    await appendFile(
      ACCESS_LOG,
      JSON.stringify({
        ts: new Date().toISOString(),
        method: req.method,
        url: req.url,
        status: 200,
        conditional: !!req.headers['if-none-match'],
        bytes: buf.length,
      }) + '\n',
    ).catch(() => {});
  }
});

server.listen(PORT, '127.0.0.1', async () => {
  const real = await realpath(ROOT_LINK).catch(() => ROOT_LINK);
  console.log(`[server] http://127.0.0.1:${PORT}  →  ${real}`);
});
