#!/usr/bin/env node
/**
 * 本地审计结果看板（纯 Node http，离线）：
 *   GET /                看板页面（静态巡检默认；可切换 live/all）
 *   GET /api/audit?mode= 运行审计并返回 JSON
 *   GET /api/stack-verify 运行合规版堆栈还原端到端校验并返回 JSON
 *   GET /report.html      已生成的静态审计报告（reports/audit-report.html）
 *   GET /api/results     最近一次 CLI 写出的 reports/audit-results.json
 * 用法：tsx audit/dashboard.ts [--port 4180]
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAudit } from './engine/auditor';
import { renderDashboardHtml, renderStaticReport } from './report-view';
import { runStackVerification } from '../tools/verify-compliant';
import type { AuditMode } from './types';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const portArgIdx = process.argv.indexOf('--port');
const PORT = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) || 4180 : 4180;

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const pathname = url.pathname;

  try {
    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderDashboardHtml());
      return;
    }

    if (pathname === '/api/audit') {
      const mode = (url.searchParams.get('mode') ?? 'static') as AuditMode;
      if (!['static', 'live', 'all'].includes(mode)) {
        sendJson(res, 400, { error: `非法 mode: ${mode}` });
        return;
      }
      const report = await runAudit(mode);
      // 同步刷新静态报告文件，便于用户直接打开 reports/audit-report.html
      try {
        fs.mkdirSync(path.join(repoRoot, 'reports'), { recursive: true });
        fs.writeFileSync(path.join(repoRoot, 'reports', 'audit-results.json'), `${JSON.stringify(report, null, 2)}\n`);
        fs.writeFileSync(path.join(repoRoot, 'reports', 'audit-report.html'), renderStaticReport(report));
      } catch {
        /* 报告落盘失败不影响 API */
      }
      sendJson(res, 200, report);
      return;
    }

    if (pathname === '/api/stack-verify') {
      const result = await runStackVerification();
      sendJson(res, 200, result);
      return;
    }

    if (pathname === '/api/results') {
      const file = path.join(repoRoot, 'reports', 'audit-results.json');
      if (!fs.existsSync(file)) {
        sendJson(res, 404, { error: '尚无 audit-results.json，请先运行 npm run audit 或在看板执行巡检' });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(fs.readFileSync(file));
      return;
    }

    if (pathname === '/report.html') {
      const file = path.join(repoRoot, 'reports', 'audit-report.html');
      if (!fs.existsSync(file)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('报告尚未生成，请先运行 npm run audit');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(file));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error('[dashboard] 请求处理失败:', err);
    sendJson(res, 500, { error: (err as Error).message, stack: (err as Error).stack });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  // eslint-disable-next-line no-console
  console.log(`\n  医疗器械售后前端 · 泄漏审计看板已启动`);
  console.log(`  本地地址: http://127.0.0.1:${PORT}`);
  console.log(`  静态报告: http://127.0.0.1:${PORT}/report.html`);
  console.log(`  按 Ctrl+C 停止\n`);
});
