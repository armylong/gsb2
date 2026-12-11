/** verify.mjs / benchmark.mjs 共用的真实浏览器测试设施：
 *  - 启动零依赖静态服务器（随机端口）
 *  - 用 playwright-core 驱动本机真实 Chrome（找不到时回退到 Playwright 缓存的 Chromium）
 *  - 网络事件台账、常用等待/选择器辅助
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');

export const FIXTURE = {
  leftId: 'manual-cnc-milling',
  rightId: 'manual-spectrum-analyzer',
  // 注意：两份手册的正文页数分布不同，表页索引并不对称；
  // 权威索引以 bench/results/fixture-scale.json 与运行时 pane.tablePages 为准。
  leftTablePages: [4, 7, 10, 12],
  rightTablePages: [4, 7, 9, 11],
  imageWidth: 2600,
  imageHeight: 1800,
};

export function findChromeExecutable() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    path.join(os.homedir(), '.cache/ms-playwright'),
    path.join(os.homedir(), 'Library/Caches/ms-playwright'),
  ];

  for (const candidate of candidates.slice(0, 7)) {
    if (fs.existsSync(candidate)) return candidate;
  }

  // 回退：在 Playwright 缓存里找最新的 Chrome for Testing / Chromium
  for (const cacheRoot of candidates.slice(7)) {
    if (!fs.existsSync(cacheRoot)) continue;
    const revisions = fs
      .readdirSync(cacheRoot)
      .filter((name) => name.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const rev of revisions) {
      const base = path.join(cacheRoot, rev);
      const found = walkFind(base, (p) =>
        /(Google Chrome for Testing|Chromium)(\.app)?\/Contents\/MacOS\/(Google Chrome for Testing|Chromium)$/.test(
          p,
        ),
      );
      if (found) return found;
    }
  }

  throw new Error(
    '未找到可用的 Chrome/Chromium；可设置 CHROME_PATH 环境变量指向浏览器可执行文件。',
  );
}

function walkFind(dir, predicate, depth = 0) {
  if (depth > 6) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && predicate(full)) return full;
    if (entry.isDirectory()) {
      const hit = walkFind(full, predicate, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export async function startStaticServer(dir = 'dist') {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'serve.mjs'), dir, '0'], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let url = null;
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('静态服务器启动超时（10s）')), 10000);
    child.stdout.on('data', (chunk) => {
      const match = String(chunk).match(/LISTENING\s+(http:\/\/[^\s]+)/);
      if (match) {
        url = match[1];
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (chunk) => process.stderr.write(`[serve] ${chunk}`));
    child.on('exit', (code) => {
      if (!url) {
        clearTimeout(timer);
        reject(new Error(`静态服务器提前退出，code=${code}`));
      }
    });
  });

  await ready;
  return {
    url,
    port: Number(new URL(url).port),
    stop: async () => {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.on('exit', resolve));
    },
  };
}

export async function launchBrowser() {
  const executablePath = findChromeExecutable();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=Translate,OptimizationHints',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ],
  });
  return { browser, executablePath };
}

export async function newPage(browser, { width = 1440, height = 900, initScript } = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    colorScheme: 'light',
  });
  if (initScript) await context.addInitScript(initScript);
  const page = await context.newPage();
  return { context, page };
}

/** 网络事件台账：保留每个请求的状态、失败原因与 Node 侧时间戳。 */
export function attachNetworkLog(page) {
  const records = [];
  const byRequest = new Map();

  page.on('request', (request) => {
    const record = {
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
      startedAt: Date.now(),
      status: null,
      failure: null,
      finishedAt: null,
    };
    byRequest.set(request, record);
    records.push(record);
  });
  page.on('response', (response) => {
    const record = byRequest.get(response.request());
    if (record) {
      record.status = response.status();
      record.finishedAt = Date.now();
    }
  });
  page.on('requestfailed', (request) => {
    const record = byRequest.get(request);
    if (record) {
      record.failure = request.failure()?.errorText ?? 'failed';
      record.finishedAt = Date.now();
    }
  });

  return {
    records,
    tableRecords: () => records.filter((r) => r.url.includes('/tables/') && r.url.endsWith('.png')),
    apiRecords: () => records.filter((r) => r.url.includes('/archives/')),
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForDebugApi(page, timeout = 15000) {
  await page.waitForFunction(() => Boolean(window.__archivePreview), null, { timeout });
}

export async function waitForPane(page, slot, timeout = 20000) {
  await page.waitForFunction(
    (slotName) => {
      const api = window.__archivePreview;
      if (!api) return false;
      const pane = api.panes().find((p) => p.slot === slotName);
      return pane && pane.archiveId && pane.pageCount > 0;
    },
    slot,
    { timeout },
  );
}

export async function debugPanes(page) {
  return page.evaluate(() => window.__archivePreview.panes());
}

export async function debugActivity(page) {
  return page.evaluate(() => window.__archivePreview.activity());
}

/** 用页码输入框跳转到 0-based 页索引（真实 UI 路径）。 */
export async function gotoPageByInput(page, slot, pageIndex) {
  const input = page.locator(`.pane[data-slot="${slot}"] [data-testid="page-input"]`);
  await input.waitFor({ state: 'visible', timeout: 5000 });
  await input.fill(String(pageIndex + 1));
  await input.press('Enter');
}

/** 等待某槽位当前高精度表图片真正解码完成且尺寸符合固定夹具。 */
export async function waitForTableImage(page, slot, timeout = 30000) {
  await page.waitForFunction(
    ({ slotName, w, h }) => {
      const paneEl = document.querySelector(`.pane[data-slot="${slotName}"]`);
      const img = paneEl?.querySelector('[data-testid="table-image"]');
      return Boolean(img && img.complete && img.naturalWidth === w && img.naturalHeight === h);
    },
    { slotName: slot, w: FIXTURE.imageWidth, h: FIXTURE.imageHeight },
    { timeout, polling: 120 },
  );
}

export async function waitForTableStatus(page, slot, phase, timeout = 15000) {
  await page.waitForFunction(
    ({ slotName, wanted }) => {
      const pane = window.__archivePreview?.panes().find((p) => p.slot === slotName);
      return pane?.currentTable?.phase?.phase === wanted;
    },
    { slotName: slot, wanted: phase },
    { timeout, polling: 120 },
  );
}
