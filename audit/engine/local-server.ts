/**
 * 审计/演示用本地静态服务器（纯 Node http，零第三方依赖）：
 *  - 托管某场景的 dist 产物；
 *  - 内置 /api/* mock 接口，保证业务页异步诊断功能离线可用；
 *  - profile=source-map-header：对存在同名 .map 的 JS 响应附加 SourceMap/X-SourceMap 头（场景 03）；
 *  - profile=strict：下发安全响应头且绝不提供 .map（合规版，map 已移走自然 404）。
 * 命令行包装见 tools/serve-dist.ts。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerProfile } from '../../scenarios/registry';

export interface ServeOptions {
  distDir: string;
  port?: number;
  profile?: ServerProfile;
  scenarioId?: string;
  quiet?: boolean;
}

export interface RunningServer {
  port: number;
  url: string;
  close: () => Promise<void>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

function handleApi(url: URL, res: http.ServerResponse, scenarioId: string | undefined): boolean {
  const pathname = url.pathname;
  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, scenarioId: scenarioId ?? 'unknown', profile: 'local-mock', time: new Date().toISOString() });
    return true;
  }
  if (pathname === '/api/documents') {
    sendJson(res, 200, { documents: ['DOC-PM9000-UM-204', 'DOC-PM9000-RM-117', 'DOC-IP7-UM-088'] });
    return true;
  }
  if (pathname === '/api/diagnosis/report') {
    const code = url.searchParams.get('code') ?? '';
    sendJson(res, 200, {
      code,
      matched: true,
      severity: '一般',
      title: `异步报告：代码 ${code} 的远程诊断摘要`,
      conclusion: '本地 mock 接口返回；真实部署时由售后诊断平台提供。',
      steps: ['核对故障代码', '按维修手册检查', '必要时预约工程师'],
      requireEngineer: false,
      kernelOk: true,
      generatedAt: new Date().toISOString(),
    });
    return true;
  }
  return false;
}

export function startDistServer(options: ServeOptions): Promise<RunningServer> {
  const distDir = path.resolve(options.distDir);
  const profile: ServerProfile = options.profile ?? 'static';
  const quiet = options.quiet ?? false;

  if (!fs.existsSync(distDir)) {
    return Promise.reject(new Error(`静态目录不存在: ${distDir}（请先运行 npm run build:all）`));
  }

  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);

      if (pathname.startsWith('/api/')) {
        if (!handleApi(url, res, options.scenarioId)) sendJson(res, 404, { error: 'unknown api' });
        return;
      }

      // 安全/对照响应头
      res.setHeader('Cache-Control', 'no-store');
      if (profile === 'strict') {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Frame-Options', 'DENY');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'",
        );
      }

      // 场景 03：响应头隐式指向同名 source map（即使 JS 内引用已被剥除）
      if (profile === 'source-map-header' && /\.js$/i.test(pathname)) {
        const mapCandidate = path.join(distDir, `${pathname}.map`);
        if (fs.existsSync(mapCandidate)) {
          const mapUrl = `${pathname}.map`;
          res.setHeader('SourceMap', mapUrl);
          res.setHeader('X-SourceMap', mapUrl);
        }
      }

      let relPath = pathname === '/' ? '/index.html' : pathname;
      let filePath = path.join(distDir, relPath);

      // 防目录穿越
      const normalizedDist = path.resolve(distDir);
      if (!path.resolve(filePath).startsWith(normalizedDist + path.sep) && path.resolve(filePath) !== normalizedDist) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const isAssetLike = relPath.startsWith('/assets/') || /\.map$/i.test(relPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        if (isAssetLike) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end(`404 Not Found: ${pathname}`);
          if (!quiet) console.log(`[serve] ${req.method} ${pathname} -> 404`);
          return;
        }
        filePath = path.join(distDir, 'index.html'); // SPA 回退
      }

      const ext = path.extname(filePath).toLowerCase();
      res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
      if (ext === '.map') res.setHeader('X-Content-Type-Options', 'nosniff');

      const stream = fs.createReadStream(filePath);
      stream.on('error', () => {
        if (!res.headersSent) res.writeHead(500);
        res.end('Internal Server Error');
      });
      stream.pipe(res);
      if (!quiet) {
        console.log(`[serve] ${req.method} ${pathname} -> ${path.relative(distDir, filePath)} (${profile}${profile === 'source-map-header' && /\.js$/i.test(pathname) ? ', +SourceMap header' : ''})`);
      }
    } catch (err) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(err));
    }
  });

  return new Promise<RunningServer>((resolve, reject) => {
    server.on('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        port,
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
          }),
      });
    });
  });
}
