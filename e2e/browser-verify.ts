/**
 * 真实浏览器端到端验证（Playwright + 本机 Chromium / Chrome）。
 *
 * 覆盖：
 *  A. 严格 CSP 响应头本身（Node 侧 fetch 校验，无放宽项）；
 *  B. 老旧构建 /legacy/：内联引导被拦、引擎存活、查询瘫痪、六类冲突族报告全部收集；
 *  C. 合规版 /app/ 业务全链路：查询、状态过滤、排序、CSV 模板导出下载、
 *     stats 动态 chunk、打印版式切换 + window.print，且业务阶段 /app/ 零 CSP 报告；
 *  D. 注入演练实验室：一键全部演练后六类冲突族在 /app/ 报告中齐备，恶意标记全部不存在；
 *  E. 审计台 /audit/：记录渲染、冲突族筛选、处置 PATCH 闭环；
 *  F. 门户 /：展示严格策略头。
 *
 * 结果写入 <artifacts>/e2e-result.json，截图与下载件保存在同目录。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';

export interface CheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface E2EResult {
  ok: boolean;
  baseUrl: string;
  at: string;
  checks: CheckResult[];
  categoryCounts: Record<string, number>;
  screenshots: string[];
}

interface AuditRecordDTO {
  id: string;
  category: string;
  status: 'open' | 'resolved';
  docPath: string;
  [key: string]: unknown;
}

const LEGACY_REQUIRED_CATEGORIES = [
  'inline-script',
  'inline-event-handler',
  'unsafe-eval',
  'inline-style',
  'unauthorized-script',
  'unauthorized-connection',
] as const;

const APP_LAB_REQUIRED_CATEGORIES = [...LEGACY_REQUIRED_CATEGORIES];

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function apiGet<T>(baseUrl: string, urlPath: string): Promise<T> {
  const res = await fetch(`${baseUrl}${urlPath}`);
  if (!res.ok) throw new Error(`API ${urlPath} -> HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function fetchReports(baseUrl: string, docNeedle: string): Promise<AuditRecordDTO[]> {
  const data = await apiGet<{ items: AuditRecordDTO[] }>(
    baseUrl,
    `/api/csp-reports?doc=${encodeURIComponent(docNeedle)}&limit=2000`,
  );
  return data.items;
}

async function waitForCategories(
  baseUrl: string,
  docNeedle: string,
  required: readonly string[],
  timeoutMs = 28_000,
): Promise<AuditRecordDTO[]> {
  const deadline = Date.now() + timeoutMs;
  let items: AuditRecordDTO[] = [];
  while (Date.now() < deadline) {
    items = await fetchReports(baseUrl, docNeedle);
    const cats = new Set(items.map((r) => r.category));
    if (required.every((c) => cats.has(c))) return items;
    await sleep(500);
  }
  return items;
}

function categoryCounts(items: AuditRecordDTO[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of items) out[r.category] = (out[r.category] ?? 0) + 1;
  return out;
}

/** 解析可用的 Chromium 可执行文件：环境变量 > Playwright 缓存新版 > 系统 Chrome。 */
export function resolveChromiumExecutable(): string | undefined {
  if (process.env.PLAYWRIGHT_CHROMIUM_PATH && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_PATH;
  }
  const home = os.homedir();
  const cacheRoots = [
    path.join(home, 'Library', 'Caches', 'ms-playwright'), // macOS
    path.join(home, '.cache', 'ms-playwright'), // Linux
  ];
  for (const cacheRoot of cacheRoots) {
    if (!fs.existsSync(cacheRoot)) continue;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(cacheRoot);
    } catch {
      continue;
    }
    const chromiumDirs = entries
      .filter((d) => /^chromium-\d+$/.test(d))
      .sort()
      .reverse();
    for (const dir of chromiumDirs) {
      const candidates = [
        path.join(cacheRoot, dir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheRoot, dir, 'chrome-mac', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(cacheRoot, dir, 'chrome-linux', 'chrome'),
        path.join(cacheRoot, dir, 'chrome-linux64', 'chrome'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
    const shellDirs = entries.filter((d) => /^chromium_headless_shell-\d+$/.test(d)).sort().reverse();
    for (const dir of shellDirs) {
      const candidates = [
        path.join(cacheRoot, dir, 'chrome-headless-shell-mac-arm64', 'chrome-headless-shell'),
        path.join(cacheRoot, dir, 'chrome-headless-shell-linux', 'chrome-headless-shell'),
      ];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }
  const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (fs.existsSync(systemChrome)) return systemChrome;
  const linuxChrome = '/usr/bin/google-chrome';
  if (fs.existsSync(linuxChrome)) return linuxChrome;
  return undefined;
}

async function launchBrowser(): Promise<Browser> {
  const exe = resolveChromiumExecutable();
  const launchOptions = {
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'],
  };
  try {
    return await chromium.launch(exe ? { ...launchOptions, executablePath: exe } : launchOptions);
  } catch (err) {
    if (!exe) throw err;
    // 指定缓存二进制失败时，回退到 Playwright 默认浏览器解析。
    return chromium.launch(launchOptions);
  }
}

function attachCspConsoleCollector(page: Page): string[] {
  const messages: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' && /Content Security Policy|violates the following|Refused to/i.test(text)) {
      messages.push(text);
    }
  });
  return messages;
}

export async function runBrowserVerification(
  baseUrl: string,
  options: { artifactsDir?: string } = {},
): Promise<E2EResult> {
  const artifactsDir = options.artifactsDir ?? path.join(process.cwd(), '.runtime', 'e2e');
  const downloadsDir = path.join(artifactsDir, 'downloads');
  fs.mkdirSync(downloadsDir, { recursive: true });

  const checks: CheckResult[] = [];
  const screenshots: string[] = [];
  const check = (name: string, ok: boolean, detail: unknown = ''): void => {
    checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
  };
  const shot = async (page: Page, name: string, fullPage = true): Promise<void> => {
    const file = path.join(artifactsDir, name);
    try {
      await page.screenshot({ path: file, fullPage });
      screenshots.push(file);
    } catch (err) {
      console.warn(`[e2e] 截图失败 ${name}:`, err);
    }
  };

  const browser = await launchBrowser();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 },
    acceptDownloads: true,
  });

  try {
    // ---------------- 0. 响应头校验 ----------------
    const headerRes = await fetch(`${baseUrl}/app/`);
    const cspHeader = headerRes.headers.get('content-security-policy') ?? '';
    check(
      'server: /app/ 响应携带严格 CSP 头且无放宽项',
      cspHeader.includes("script-src 'self'") &&
        cspHeader.includes("style-src 'self'") &&
        !/unsafe-inline|unsafe-eval|unsafe-hashes|(^|[\s;])\*([\s;]|$)/i.test(cspHeader),
      cspHeader,
    );
    const legacyHeaderRes = await fetch(`${baseUrl}/legacy/`);
    const legacyCsp = legacyHeaderRes.headers.get('content-security-policy') ?? '';
    check('server: /legacy/ 使用同一套严格 CSP 头', legacyCsp === cspHeader, legacyCsp.slice(0, 120));

    // ---------------- A. 老旧构建 ----------------
    const legacyPage = await context.newPage();
    const legacyConsole = attachCspConsoleCollector(legacyPage);
    await legacyPage.goto(`${baseUrl}/legacy/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await legacyPage.waitForSelector('[data-testid="legacy-log"]', { timeout: 15_000 });
    await legacyPage
      .waitForFunction(() => (window as unknown as Record<string, unknown>).__LEGACY_SELFTEST_DONE__ === true, {
        timeout: 16_000,
      })
      .catch(() => undefined);
    await sleep(1800); // 等待 report-uri 上报到达

    const legacyBoot = await legacyPage.evaluate(() => ({
      boot: (window as unknown as Record<string, unknown>).__LEGACY_INLINE_BOOT,
      engine: (window as unknown as Record<string, unknown>).__LEGACY_ENGINE_RAN__,
    }));
    check('legacy: 内联引导脚本被 CSP 阻断（标记未定义）', legacyBoot.boot === undefined, JSON.stringify(legacyBoot));
    check('legacy: 同源外部引擎在 CSP 下正常执行', legacyBoot.engine === true, JSON.stringify(legacyBoot));

    const rowsBefore = await legacyPage.locator('[data-testid="legacy-table"] tbody tr').count();
    await legacyPage.fill('[data-testid="legacy-search"]', '不存在的关键字ZZZ');
    await legacyPage.click('[data-testid="legacy-btn-query"]');
    await sleep(400);
    const rowsAfterQuery = await legacyPage.locator('[data-testid="legacy-table"] tbody tr').count();
    check('legacy: 内联查询按钮失效（表格行数不变化，业务瘫痪）', rowsBefore === rowsAfterQuery, `${rowsBefore} -> ${rowsAfterQuery}`);

    for (const id of ['legacy-btn-sort', 'legacy-btn-export', 'legacy-btn-page']) {
      await legacyPage.click(`[data-testid="${id}"]`).catch(() => undefined);
      await sleep(220);
    }
    await sleep(2200);
    await shot(legacyPage, 'legacy-conflicts.png');

    const legacyReports = await waitForCategories(baseUrl, '/legacy/', LEGACY_REQUIRED_CATEGORIES);
    const legacyCats = categoryCounts(legacyReports);
    fs.writeFileSync(path.join(artifactsDir, 'legacy-reports.json'), JSON.stringify(legacyReports, null, 2), 'utf8');
    for (const cat of LEGACY_REQUIRED_CATEGORIES) {
      check(`legacy: 审计收集到冲突族「${cat}」`, (legacyCats[cat] ?? 0) > 0, `count=${legacyCats[cat] ?? 0}; all=${JSON.stringify(legacyCats)}`);
    }
    check('legacy: CSP 违规报告总量充足（>=8）', legacyReports.length >= 8, `n=${legacyReports.length}`);
    check('legacy: 浏览器控制台出现 CSP 拦截日志', legacyConsole.length >= 3, `consoleCsp=${legacyConsole.length}`);
    await legacyPage.close();

    // ---------------- B. 合规版业务全链路 ----------------
    const appPage = await context.newPage();
    const appConsole = attachCspConsoleCollector(appPage);
    const requestedUrls: string[] = [];
    appPage.on('request', (req) => requestedUrls.push(req.url()));

    // 桩接 window.print 以验证打印按钮确实调用打印（不弹系统对话框）。
    await appPage.addInitScript(
      `(() => { window.__PRINT_CALLS__ = 0; window.print = function () { window.__PRINT_CALLS__ += 1; }; })();`,
    );

    await appPage.goto(`${baseUrl}/app/`, { waitUntil: 'networkidle', timeout: 30_000 });
    await appPage.waitForSelector('[data-testid="voucher-tbody"] tr', { timeout: 15_000 });
    await sleep(400);

    const initialRows = await appPage.locator('[data-testid="voucher-tbody"] tr').count();
    check('app: 首屏渲染全部 24 条凭证', initialRows === 24, `rows=${initialRows}`);
    const badgeText = (await appPage.textContent('[data-testid="csp-badge"]')) ?? '';
    check('app: CSP 徽章读取到严格策略', /严格 CSP 生效/.test(badgeText), badgeText);

    const reportsDuringBusinessStart = await fetchReports(baseUrl, '/app/');
    check('app: 业务操作开始前 /app/ 无历史报告（独立数据目录）', reportsDuringBusinessStart.length === 0, `n=${reportsDuringBusinessStart.length}`);

    // 查询：精确关键词
    await appPage.fill('[data-testid="search-input"]', '沈砚秋');
    await appPage.click('[data-testid="query-btn"]');
    await appPage.waitForTimeout(300);
    const searchedRows = await appPage.locator('[data-testid="voucher-tbody"] tr').count();
    const firstVoucher = await appPage.textContent('[data-testid="voucher-tbody"] tr .cell-voucher');
    check('app: 关键词查询精确过滤（沈砚秋 -> 1 条 JY-2026-0101）', searchedRows === 1 && firstVoucher?.includes('JY-2026-0101') === true, `rows=${searchedRows}, first=${firstVoucher}`);

    // 重置
    await appPage.click('[data-testid="reset-btn"]');
    await appPage.waitForTimeout(200);
    const resetRows = await appPage.locator('[data-testid="voucher-tbody"] tr').count();
    check('app: 重置恢复全量 24 条', resetRows === 24, `rows=${resetRows}`);

    // 状态过滤：逾期 = 4 条
    await appPage.selectOption('[data-testid="status-filter"]', 'overdue');
    await appPage.click('[data-testid="query-btn"]');
    await appPage.waitForTimeout(300);
    const overdueRows = await appPage.locator('[data-testid="voucher-tbody"] tr').count();
    const allOverdue = await appPage.$$eval('[data-testid="voucher-tbody"] [data-testid="status-badge"]', (els) =>
      els.every((e) => e.textContent?.trim() === '逾期'),
    );
    check('app: 状态过滤「逾期」= 4 条且徽章正确', overdueRows === 4 && allOverdue, `rows=${overdueRows}, allOverdue=${allOverdue}`);
    await appPage.click('[data-testid="reset-btn"]');
    await appPage.waitForTimeout(200);

    // 排序：借阅日期升/降
    await appPage.click('[data-testid="sort-borrowDate"]');
    await appPage.waitForTimeout(250);
    const datesAsc = await appPage.$$eval('#voucher-tbody tr', (trs) => trs.map((tr) => tr.children[4]?.textContent?.trim() ?? ''));
    const ascSorted = datesAsc.every((d, i) => i === 0 || (datesAsc[i - 1] ?? '') <= d);
    check('app: 按借阅日期升序正确（首条 2026-08-05）', ascSorted && datesAsc[0] === '2026-08-05', `first=${datesAsc[0]}, last=${datesAsc[datesAsc.length - 1]}`);
    await appPage.click('[data-testid="sort-borrowDate"]');
    await appPage.waitForTimeout(250);
    const datesDesc = await appPage.$$eval('#voucher-tbody tr', (trs) => trs.map((tr) => tr.children[4]?.textContent?.trim() ?? ''));
    const descSorted = datesDesc.every((d, i) => i === 0 || (datesDesc[i - 1] ?? '') >= d);
    check('app: 再次点击切换降序正确（首条 2026-10-22）', descSorted && datesDesc[0] === '2026-10-22', `first=${datesDesc[0]}`);

    // 模板导出：动态 chunk + 真实下载
    const downloadPromise = appPage.waitForEvent('download', { timeout: 20_000 });
    await appPage.click('[data-testid="export-btn"]');
    const download = await downloadPromise;
    const suggestedName = download.suggestedFilename();
    const dlPath = path.join(downloadsDir, suggestedName || 'voucher-template.csv');
    await download.saveAs(dlPath);
    const csv = fs.readFileSync(dlPath, 'utf8');
    check(
      'app: 模板导出触发真实 CSV 下载且内容含表头/数据/BOM',
      suggestedName.endsWith('.csv') && csv.includes('凭证号') && csv.includes('JY-2026') && csv.charCodeAt(0) === 0xfeff,
      `file=${suggestedName}, bytes=${csv.length}`,
    );
    check('app: 导出器经动态 import 按需加载 chunks/exporter', requestedUrls.some((u) => /chunks\/exporter/i.test(u)), requestedUrls.filter((u) => /chunks\//.test(u)).join(' , '));

    // 统计看板：按需 chunk
    await appPage.click('[data-testid="tab-stats"]');
    await appPage.waitForSelector('[data-testid="stats-cards"]', { timeout: 15_000 });
    await sleep(400);
    const statValues = await appPage.$$eval('[data-testid="stat-value"]', (els) => els.map((e) => e.textContent?.trim() ?? ''));
    const statsMarker = await appPage.evaluate(() => (window as unknown as Record<string, unknown>)['stats-chunk-loaded'] === true);
    check('app: 统计看板懒加载并渲染 4 张卡片（总量 24）', statValues.length === 4 && statValues[3] === '24', JSON.stringify(statValues));
    check('app: stats chunk 经网络按需加载且执行标记存在', requestedUrls.some((u) => /chunks\/stats/i.test(u)) && statsMarker, `statsMarker=${statsMarker}`);
    await shot(appPage, 'app-stats.png');
    await appPage.click('[data-testid="tab-vouchers"]');
    await appPage.waitForTimeout(200);

    // 打印版式切换 + 打印
    await appPage.click('[data-testid="layout-compact"]');
    await appPage.waitForTimeout(150);
    const compactLayout = await appPage.evaluate(() => document.body.dataset.printLayout);
    const compactPressed = await appPage.getAttribute('[data-testid="layout-compact"]', 'aria-pressed');
    check('app: 打印版式切换为紧凑归档', compactLayout === 'compact' && compactPressed === 'true', `layout=${compactLayout}, pressed=${compactPressed}`);
    await appPage.click('[data-testid="print-btn"]');
    await sleep(300);
    const printCalls = await appPage.evaluate(() => (window as unknown as Record<string, number>).__PRINT_CALLS__ ?? 0);
    check('app: 打印按钮调用 window.print（打印样式由外部 CSS 控制）', printCalls === 1, `printCalls=${printCalls}`);
    await appPage.click('[data-testid="layout-standard"]');
    await appPage.waitForTimeout(150);
    await shot(appPage, 'app-compliant.png');

    // 业务阶段零违规（在运行演练实验室之前）
    const businessReports = await fetchReports(baseUrl, '/app/');
    check('app: 全部业务交互阶段零 CSP 违规报告', businessReports.length === 0, `n=${businessReports.length}; ${JSON.stringify(categoryCounts(businessReports))}`);
    check('app: 业务阶段浏览器控制台无 CSP 报错', appConsole.length === 0, appConsole.slice(0, 3).join(' | '));

    // ---------------- C. 注入演练实验室 ----------------
    await appPage.click('[data-testid="lab-run-all"]');
    await appPage.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__LAB_RUN_ALL_DONE__ === true,
      { timeout: 35_000 },
    );
    await sleep(2500); // 等待报告上报
    const labReports = await waitForCategories(baseUrl, '/app/', APP_LAB_REQUIRED_CATEGORIES);
    const labCats = categoryCounts(labReports);
    fs.writeFileSync(path.join(artifactsDir, 'app-lab-reports.json'), JSON.stringify(labReports, null, 2), 'utf8');
    for (const cat of APP_LAB_REQUIRED_CATEGORIES) {
      check(`lab: 合规页注入演练产生冲突族「${cat}」拦截记录`, (labCats[cat] ?? 0) > 0, `count=${labCats[cat] ?? 0}; all=${JSON.stringify(labCats)}`);
    }

    const markers = await appPage.evaluate(() => ({
      inlineScript: (window as unknown as Record<string, unknown>).__LAB_INLINE_SCRIPT_PWNED__,
      inlineHandler: (window as unknown as Record<string, unknown>).__LAB_HANDLER_PWNED__,
      eval: (window as unknown as Record<string, unknown>).__LAB_EVAL_PWNED__,
      functionCtor: (window as unknown as Record<string, unknown>).__LAB_FN_PWNED__,
    }));
    const noPwn = Object.values(markers).every((v) => v === undefined);
    check('lab: 四类恶意载荷标记均未写入（注入被彻底阻断）', noPwn, JSON.stringify(markers));

    const labLogText = (await appPage.textContent('[data-testid="lab-log"]')) ?? '';
    check(
      'lab: 演练日志含明确 CSP 拦截证据并完成全部场景',
      /CSP 拦截|被浏览器拒绝|被阻断|已被 CSP/.test(labLogText) && labLogText.includes('全部演练派发完成'),
      labLogText.slice(-600),
    );
    const labConsoleCsp = appConsole.filter((t) => /Content Security Policy|Refused/i.test(t));
    check('lab: 浏览器控制台留有 CSP 拦截错误', labConsoleCsp.length >= 4, `cspConsole=${labConsoleCsp.length}`);
    await shot(appPage, 'app-injection-lab.png', true);
    await appPage.close();

    // ---------------- D. 审计台闭环 ----------------
    const auditPage = await context.newPage();
    await auditPage.goto(`${baseUrl}/audit/`, { waitUntil: 'networkidle', timeout: 30_000 });
    await auditPage.waitForSelector('[data-testid="audit-table-body"] tr', { timeout: 15_000 });
    await sleep(1000);
    const auditRowCount = await auditPage.locator('[data-testid="audit-table-body"] tr').count();
    check('audit: 审计台渲染违规记录表格（>=8 行）', auditRowCount >= 8, `rows=${auditRowCount}`);
    const summaryBefore = await apiGet<{ total: number; resolved: number }>(baseUrl, '/api/csp-reports/summary');
    check('audit: 汇总卡片 API 有数据', summaryBefore.total >= 14, `total=${summaryBefore.total}`);

    await auditPage.selectOption('[data-testid="audit-filter-category"]', 'unsafe-eval');
    await sleep(700);
    const evalRowTexts = await auditPage.$$eval('#audit-table-body tr', (trs) => trs.map((tr) => tr.textContent ?? ''));
    check(
      'audit: 按冲突族筛选 unsafe-eval 结果正确',
      evalRowTexts.length > 0 && evalRowTexts.every((t) => t.includes('动态求值')),
      `rows=${evalRowTexts.length}`,
    );
    await auditPage.selectOption('[data-testid="audit-filter-category"]', '');
    await auditPage.selectOption('[data-testid="audit-filter-status"]', 'open');
    await sleep(700);

    const resolveBtn = auditPage.locator('[data-testid="resolve-btn"]').first();
    await resolveBtn.waitFor({ state: 'visible', timeout: 8000 });
    const resolvedId = await resolveBtn.getAttribute('data-id');
    await resolveBtn.click();
    await auditPage.waitForTimeout(1000);
    const summaryAfter = await apiGet<{ resolved: number }>(baseUrl, '/api/csp-reports/summary');
    const resolvedList = await fetchReports(baseUrl, '');
    const target = resolvedList.find((r) => r.id === resolvedId);
    check('audit: 标记已处置经 PATCH 持久化并可查询', summaryAfter.resolved >= 1 && target?.status === 'resolved', `id=${resolvedId}, resolved=${summaryAfter.resolved}, status=${target?.status}`);
    await shot(auditPage, 'audit-console.png');
    await auditPage.close();

    // ---------------- E. 门户 ----------------
    const portalPage = await context.newPage();
    await portalPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle', timeout: 30_000 });
    await portalPage.waitForSelector('.portal-btn', { timeout: 15_000 });
    await portalPage
      .waitForFunction(
        () => {
          const el = document.getElementById('policy-line');
          return !!el && !!el.textContent && !el.textContent.includes('加载中');
        },
        { timeout: 8000 },
      )
      .catch(() => undefined);
    await sleep(300);
    const policyLine = (await portalPage.textContent('#policy-line')) ?? '';
    check('portal: 门户展示实际严格 CSP 策略且无放宽项', policyLine.includes("script-src 'self'") && !/unsafe/i.test(policyLine), policyLine.slice(0, 220));
    await shot(portalPage, 'portal.png');
    await portalPage.close();

    const allReports = await fetchReports(baseUrl, '');
    const result: E2EResult = {
      ok: checks.every((c) => c.ok),
      baseUrl,
      at: new Date().toISOString(),
      checks,
      categoryCounts: categoryCounts(allReports),
      screenshots,
    };
    fs.writeFileSync(path.join(artifactsDir, 'e2e-result.json'), JSON.stringify(result, null, 2), 'utf8');
    return result;
  } finally {
    await context.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

function renderCliSummary(result: E2EResult): string {
  const lines: string[] = [];
  lines.push(`\n========== 真实浏览器验证结果 ${result.ok ? 'PASS' : 'FAIL'} ==========`);
  for (const c of result.checks) {
    lines.push(`${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : `\n    detail: ${c.detail}`}`);
  }
  lines.push('');
  lines.push('全量报告冲突族计数: ' + JSON.stringify(result.categoryCounts));
  lines.push('截图/证据目录: .runtime/e2e/');
  lines.push('==================================================\n');
  return lines.join('\n');
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  const base = process.argv[2] ?? process.env.BASE_URL ?? 'http://127.0.0.1:8080';
  runBrowserVerification(base)
    .then((result) => {
      process.stdout.write(renderCliSummary(result));
      process.exit(result.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error('[e2e] 验证执行异常:', err);
      process.exit(1);
    });
}
