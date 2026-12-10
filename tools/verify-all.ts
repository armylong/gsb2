/**
 * 一键全链路验证编排：
 *   1. npm run build（Node 工具类型编译 + 合规前端类型检查 + 老旧/ Web 产物构建）
 *   2. 合规门禁检查（config/compliance-check.json：合规目标零阻断、老旧目标六族全检出）
 *   3. 在随机空闲端口启动严格 CSP 服务，使用独立审计数据目录 .runtime/verify-audit
 *   4. 运行 Playwright 真实浏览器全场景验证（e2e/browser-verify.ts）
 *   5. 汇总审计摘要，写出 .runtime/verification-report.md 与 verify-result.json
 *   6. 关闭服务；任一环失败则进程退出码非 0
 *
 * 用法：node build/node/tools/verify-all.js
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBrowserVerification, type E2EResult } from '../e2e/browser-verify.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, '../../..');
const RUNTIME_DIR = path.join(REPO_ROOT, '.runtime');
const VERIFY_AUDIT_DIR = path.join(RUNTIME_DIR, 'verify-audit');
const E2E_DIR = path.join(RUNTIME_DIR, 'e2e');

function log(msg: string): void {
  console.log(`[verify-all] ${msg}`);
}

function runStep(command: string, args: string[], opts: { inherit?: boolean; cwd?: string } = {}): number {
  const result = spawnSync(command, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    stdio: opts.inherit === false ? 'pipe' : 'inherit',
    env: process.env,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr && typeof addr === 'object') {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        srv.close(() => reject(new Error('无法获取空闲端口')));
      }
    });
    srv.on('error', reject);
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return;
      lastErr = `HTTP ${res.status}`;
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`服务健康检查超时: ${lastErr}`);
}

async function fetchSummary(baseUrl: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${baseUrl}/api/csp-reports/summary`);
  if (!res.ok) throw new Error(`summary HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function writeReport(args: {
  buildOk: boolean;
  checkerExit: number | null;
  e2e: E2EResult | null;
  summary: Record<string, unknown> | null;
  baseUrl: string;
}): void {
  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const { buildOk, checkerExit, e2e, summary, baseUrl } = args;
  const lines: string[] = [];
  lines.push('# 全链路验证报告');
  lines.push('');
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push(`- 服务地址：${baseUrl}`);
  lines.push(`- 构建（含 app TS 类型检查）：${buildOk ? '✅ 通过' : '❌ 失败'}`);
  lines.push(`- 产物合规门禁：${checkerExit === 0 ? '✅ 通过' : `❌ 失败（exit=${checkerExit}）`}`);
  lines.push(`- 真实浏览器 E2E：${e2e ? (e2e.ok ? '✅ 全部断言通过' : '❌ 存在失败断言') : '⚠️ 未执行/异常'}`);
  lines.push('');
  if (summary) {
    lines.push('## 审计汇总');
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify(summary, null, 2));
    lines.push('```');
    lines.push('');
  }
  if (e2e) {
    lines.push('## E2E 断言明细');
    lines.push('');
    for (const c of e2e.checks) {
      lines.push(`- ${c.ok ? '✅' : '❌'} ${c.name}${c.ok ? '' : `\n  - ${c.detail}`}`);
    }
    lines.push('');
    lines.push('## 证据文件');
    lines.push('');
    for (const s of e2e.screenshots) lines.push(`- ${path.relative(REPO_ROOT, s)}`);
    lines.push(`- .runtime/e2e/e2e-result.json`);
    lines.push(`- .runtime/e2e/legacy-reports.json`);
    lines.push(`- .runtime/e2e/app-lab-reports.json`);
  }
  fs.writeFileSync(path.join(RUNTIME_DIR, 'verification-report.md'), lines.join('\n'), 'utf8');

  fs.writeFileSync(
    path.join(RUNTIME_DIR, 'verify-result.json'),
    JSON.stringify(
      {
        at: new Date().toISOString(),
        buildOk,
        checkerExit,
        e2eOk: e2e?.ok ?? false,
        e2eChecks: e2e?.checks ?? [],
        summary,
      },
      null,
      2,
    ),
    'utf8',
  );
}

async function main(): Promise<number> {
  // 干净的验证数据目录，保证断言不受历史报告干扰。
  fs.rmSync(VERIFY_AUDIT_DIR, { recursive: true, force: true });
  fs.rmSync(E2E_DIR, { recursive: true, force: true });
  fs.mkdirSync(E2E_DIR, { recursive: true });

  log('步骤 1/4：构建全部工程产物…');
  const buildExit = runStep('npm', ['run', 'build']);
  const buildOk = buildExit === 0;
  if (!buildOk) {
    writeReport({ buildOk: false, checkerExit: null, e2e: null, summary: null, baseUrl: '' });
    log('构建失败，终止验证。详见上方构建输出。');
    return 1;
  }
  log('构建完成。');

  log('步骤 2/4：运行产物合规门禁检查…');
  const checkerExit = runStep(process.execPath, [
    path.join(REPO_ROOT, 'build', 'node', 'tools', 'check-artifacts.js'),
    '--config',
    path.join(REPO_ROOT, 'config', 'compliance-check.json'),
    '--target',
    'all',
  ]);
  log(`合规门禁退出码: ${checkerExit}`);

  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  log(`步骤 3/4：在 ${baseUrl} 启动严格 CSP 服务（审计目录 ${path.relative(REPO_ROOT, VERIFY_AUDIT_DIR)}）…`);

  const serverLog = fs.createWriteStream(path.join(RUNTIME_DIR, 'verify-server.log'), { flags: 'a' });
  const server: ChildProcess = spawn(
    process.execPath,
    [path.join(REPO_ROOT, 'build', 'node', 'src', 'server', 'server.js'), '--port', String(port), '--host', '127.0.0.1'],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, AUDIT_DATA_DIR: VERIFY_AUDIT_DIR },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  server.stdout?.pipe(serverLog);
  server.stderr?.pipe(serverLog);
  server.on('exit', (code) => log(`服务进程退出 code=${code}`));

  let e2e: E2EResult | null = null;
  let summary: Record<string, unknown> | null = null;
  let e2eError: unknown = null;
  try {
    await waitForHealth(baseUrl);
    log('服务健康检查通过。');

    log('步骤 4/4：运行 Playwright 真实浏览器验证…');
    try {
      e2e = await runBrowserVerification(baseUrl, { artifactsDir: E2E_DIR });
      process.stdout.write(`\n[verify-all] E2E ${e2e.ok ? '全部通过' : '存在失败'}：${e2e.checks.filter((c) => c.ok).length}/${e2e.checks.length}\n`);
      for (const c of e2e.checks) {
        if (!c.ok) console.log(`  ✗ ${c.name}\n    ${c.detail}`);
      }
    } catch (err) {
      e2eError = err;
      console.error('[verify-all] E2E 执行异常:', err);
    }

    try {
      summary = await fetchSummary(baseUrl);
    } catch (err) {
      console.warn('[verify-all] 读取审计摘要失败:', err);
    }
  } finally {
    server.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (!server.killed) server.kill('SIGKILL');
    serverLog.end();
  }

  writeReport({ buildOk, checkerExit, e2e, summary, baseUrl });
  log(`验证报告: ${path.relative(REPO_ROOT, path.join(RUNTIME_DIR, 'verification-report.md'))}`);

  const checkerPass = checkerExit === 0;
  const e2ePass = e2e?.ok === true && e2eError === null;
  if (checkerPass && e2ePass) {
    log('🎉 全链路验证通过：合规门禁 PASS + 真实浏览器断言全部 PASS。');
    return 0;
  }
  log(`验证未全部通过：checker=${checkerPass ? 'PASS' : 'FAIL'}, e2e=${e2ePass ? 'PASS' : 'FAIL'}`);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('[verify-all] 编排失败:', err);
    process.exit(1);
  });
