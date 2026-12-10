/**
 * 档案室借阅凭证 CSP 工程 · 本地严格策略服务。
 *
 * 职责：
 *  1. 对所有响应下发「不带任何放宽项」的严格 Content-Security-Policy 头；
 *  2. 托管三套产物：/legacy/（老旧问题构建）、/app/（合规重构版）、/audit/（审计台）、/portal/（门户）；
 *  3. 接收浏览器 CSP report-uri 上报（POST /csp/report）并写入事件溯源存储；
 *  4. 提供审计 API：列表 / 汇总 / 处置流转 / Markdown 导出 / 演练探针；
 *  5. 提供 /api/csp/policy 让页面与验证脚本读取当前实际下发的策略。
 *
 * 用法：node build/node/src/server/server.js [--port 8080] [--host 127.0.0.1] [--data-dir .runtime/audit]
 * 环境变量：PORT / HOST / AUDIT_DATA_DIR 等价。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildStrictCspHeader,
  assertNoCspRelaxations,
  unwrapCspReport,
  type LabScenario,
  type ViolationCategory,
} from '../../shared/csp-policy.js';
import { ReportStore, type AuditStatus } from './report-store.js';
import { serveMountedStatic, serveSingleFile, type Mount } from './static.js';

const __filename = fileURLToPath(import.meta.url);
// 编译产物位于 <repo>/build/node/src/server/，回退四级到仓库根。
const REPO_ROOT = path.resolve(path.dirname(__filename), '../../../../');

interface ServerArgs {
  port: number;
  host: string;
  dataDir: string;
  distDir: string;
}

function parseArgs(argv: string[]): ServerArgs {
  const args = {
    port: Number(process.env.PORT ?? '8080'),
    host: process.env.HOST ?? '127.0.0.1',
    dataDir: process.env.AUDIT_DATA_DIR ?? path.join(REPO_ROOT, '.runtime', 'audit'),
    distDir: process.env.DIST_DIR ?? path.join(REPO_ROOT, 'dist'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = argv[i + 1];
    if (a === '--port' && next) args.port = Number(next);
    if (a === '--host' && next) args.host = next;
    if (a === '--data-dir' && next) args.dataDir = path.resolve(next);
    if (a === '--dist-dir' && next) args.distDir = path.resolve(next);
  }
  if (!Number.isFinite(args.port) || args.port < 0 || args.port > 65535) {
    throw new Error(`非法端口: ${String(args.port)}`);
  }
  return args;
}

function readJsonBody(req: http.IncomingMessage, limitBytes = 1_048_576): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('请求体超过大小限制'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err instanceof Error ? err : new Error('JSON 解析失败'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function applySecurityHeaders(res: http.ServerResponse, cspHeader: string): void {
  res.setHeader('Content-Security-Policy', cspHeader);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'accelerometer=(), camera=(), geolocation=(), gyroscope=(), microphone=(), usb=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
}

const VALID_CATEGORIES: readonly ViolationCategory[] = [
  'inline-script',
  'inline-event-handler',
  'unsafe-eval',
  'inline-style',
  'unauthorized-script',
  'unauthorized-connection',
  'unauthorized-resource',
  'unknown',
];
const VALID_SCENARIOS: readonly LabScenario[] = [
  'inline-script',
  'inline-handler',
  'eval',
  'function-ctor',
  'inline-style',
  'bad-script',
  'exfil-fetch',
  'exfil-img',
];

export function createServer(args: ServerArgs): { server: http.Server; store: ReportStore; cspHeader: string } {
  const cspHeader = buildStrictCspHeader();
  assertNoCspRelaxations(cspHeader);
  const store = new ReportStore(args.dataDir);

  const mounts: Mount[] = [
    { prefix: '/legacy/', root: path.join(args.distDir, 'legacy') },
    { prefix: '/app/', root: path.join(args.distDir, 'app') },
    { prefix: '/audit/', root: path.join(args.distDir, 'audit') },
    { prefix: '/portal/', root: path.join(args.distDir, 'portal') },
  ];

  const server = http.createServer(async (req, res) => {
    try {
      applySecurityHeaders(res, cspHeader);
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const pathname = url.pathname;
      const method = req.method ?? 'GET';

      // ---------- CSP 违规报告收集 ----------
      if (method === 'POST' && (pathname === '/csp/report' || pathname === '/csp-report')) {
        const body = await readJsonBody(req);
        const report = unwrapCspReport(body);
        if (!report) {
          sendJson(res, 400, { ok: false, error: '无法识别的 CSP 报告体' });
          return;
        }
        const record = store.addCspReport(report);
        sendJson(res, 201, { ok: true, id: record.id, category: record.category });
        return;
      }

      // ---------- 演练探针（场景关联，非攻击流量） ----------
      if (method === 'POST' && pathname === '/api/probe') {
        const body = (await readJsonBody(req)) as { scenario?: string; label?: string; docUri?: string };
        if (!body.scenario || !VALID_SCENARIOS.includes(body.scenario as LabScenario)) {
          sendJson(res, 400, { ok: false, error: `scenario 必须是 ${VALID_SCENARIOS.join(' | ')}` });
          return;
        }
        const probe = store.addProbe({
          scenario: body.scenario as LabScenario,
          label: body.label,
          docUri: body.docUri,
        });
        sendJson(res, 201, { ok: true, id: probe.id });
        return;
      }

      // ---------- 健康检查 / 策略读取 ----------
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, service: 'archive-voucher-csp-server', reports: store.summary().total });
        return;
      }

      if (method === 'GET' && pathname === '/api/csp/policy') {
        sendJson(res, 200, {
          header: cspHeader,
          reportPath: '/csp/report',
          relaxations: [],
          strict: true,
        });
        return;
      }

      // ---------- 审计 API ----------
      if (method === 'GET' && pathname === '/api/csp-reports/summary') {
        sendJson(res, 200, store.summary());
        return;
      }

      if (method === 'GET' && pathname === '/api/csp-reports/export') {
        const format = url.searchParams.get('format') === 'json' ? 'json' : 'md';
        const query = {
          docContains: url.searchParams.get('doc') ?? undefined,
          category: url.searchParams.get('category') ?? undefined,
          status: (url.searchParams.get('status') as AuditStatus | null) ?? undefined,
        };
        if (format === 'json') {
          const items = store.list({ ...query, limit: 10000 });
          const payload = JSON.stringify(items, null, 2);
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Disposition': 'attachment; filename="csp-audit-report.json"',
          });
          res.end(payload);
        } else {
          const markdown = store.exportMarkdown(query);
          res.writeHead(200, {
            'Content-Type': 'text/markdown; charset=utf-8',
            'Content-Disposition': 'attachment; filename="csp-audit-report.md"',
          });
          res.end(markdown);
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/csp-reports') {
        const category = url.searchParams.get('category') ?? undefined;
        const status = url.searchParams.get('status') ?? undefined;
        const scenario = url.searchParams.get('scenario') ?? undefined;
        const limitParam = Number(url.searchParams.get('limit') ?? '500');
        const items = store.list({
          docContains: url.searchParams.get('doc') ?? undefined,
          category: category && VALID_CATEGORIES.includes(category as ViolationCategory) ? category : category,
          status: status === 'open' || status === 'resolved' ? status : undefined,
          scenario: scenario && VALID_SCENARIOS.includes(scenario as LabScenario) ? (scenario as LabScenario) : undefined,
          limit: Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 2000) : 500,
        });
        sendJson(res, 200, { items, total: store.summary().total });
        return;
      }

      const statusMatch = pathname.match(/^\/api\/csp-reports\/([^/]+)\/status$/);
      if (method === 'PATCH' && statusMatch) {
        const id = decodeURIComponent(statusMatch[1] ?? '');
        const body = (await readJsonBody(req)) as { status?: string; note?: string };
        if (body.status !== 'open' && body.status !== 'resolved') {
          sendJson(res, 400, { ok: false, error: "status 必须是 'open' 或 'resolved'" });
          return;
        }
        const record = store.setStatus(id, body.status as AuditStatus, body.note);
        if (!record) {
          sendJson(res, 404, { ok: false, error: `记录不存在: ${id}` });
          return;
        }
        sendJson(res, 200, { ok: true, record });
        return;
      }

      // ---------- 页面友好的无斜杠跳转 ----------
      if (method === 'GET' && (pathname === '/legacy' || pathname === '/app' || pathname === '/audit' || pathname === '/portal')) {
        res.writeHead(301, { Location: `${pathname}/` });
        res.end();
        return;
      }

      // ---------- 根门户 ----------
      if (method === 'GET' && pathname === '/') {
        const portalIndex = path.join(args.distDir, 'portal', 'index.html');
        if (serveSingleFile(req, res, portalIndex)) return;
      }

      // ---------- 根级 favicon ----------
      if (method === 'GET' && pathname === '/favicon.svg') {
        if (serveSingleFile(req, res, path.join(args.distDir, 'favicon.svg'))) return;
      }

      // ---------- 三套挂载产物 ----------
      for (const mount of mounts) {
        if (serveMountedStatic(req, res, mount, pathname)) return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + pathname);
    } catch (err) {
      console.error('[server] 请求处理失败:', err);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Internal Error' });
      } else {
        res.end();
      }
    }
  });

  return { server, store, cspHeader };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(path.join(args.distDir, 'app', 'index.html'))) {
    console.warn(`[server] 警告：未发现 ${path.join(args.distDir, 'app', 'index.html')}，请先执行 npm run build`);
  }
  const { server, cspHeader } = createServer(args);
  server.listen(args.port, args.host, () => {
    const actualPort = (server.address() as { port?: number } | null)?.port ?? args.port;
    const base = `http://${args.host}:${actualPort}`;
    console.log('');
    console.log('==============================================================');
    console.log(' 档案室借阅凭证 · 严格 CSP 本地服务已启动');
    console.log('--------------------------------------------------------------');
    console.log(`  CSP 响应头（无放宽项）:`);
    console.log(`   ${cspHeader}`);
    console.log('--------------------------------------------------------------');
    console.log(`  门户导航        ${base}/`);
    console.log(`  老旧问题构建    ${base}/legacy/   （预期多类 CSP 冲突）`);
    console.log(`  合规重构版      ${base}/app/      （业务零违规 + 注入演练）`);
    console.log(`  违规审计台      ${base}/audit/`);
    console.log(`  CSP 报告收集    POST ${base}${CSP_REPORT_PATH_ALIAS}`);
    console.log(`  审计事件目录    ${args.dataDir}`);
    console.log('--------------------------------------------------------------');
    console.log(' 按 Ctrl+C 停止服务');
    console.log('==============================================================');
    console.log(`SERVER_READY ${base}`);
  });

  const shutdown = (signal: string) => {
    console.log(`\n[server] 收到 ${signal}，正在关闭…`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const CSP_REPORT_PATH_ALIAS = '/csp/report';

// 仅在被直接执行时启动（被 verify-all 以子进程方式启动时同样走 main）。
main();
