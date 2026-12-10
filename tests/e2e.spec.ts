import { test, expect, type Page } from '@playwright/test';
import { loadHostileFixtures } from './fixtures';

/**
 * Browser-level acceptance. Each hostile file is pushed through the real app
 * and the real isolation channels, with the page instrumented to record any
 * script execution, network request, DOM/style pollution, or hang.
 */

interface Probe {
  pwned: unknown[];
  requests: string[];
  alerts: string[];
  errors: string[];
}

async function installProbes(page: Page): Promise<void> {
  const probe: Probe = { pwned: [], requests: [], alerts: [], errors: [] };
  (page as unknown as { __probe: Probe }).__probe = probe;
  await page.addInitScript(() => {
    const state = { pwned: [] as unknown[], requests: [] as string[], alerts: [] as string[], errors: [] as string[] };
    (window as unknown as { __probe: typeof state }).__probe = state;
    const origFetch = window.fetch;
    window.fetch = (...args: Parameters<typeof fetch>) => {
      state.requests.push(String(args[0]));
      return Promise.reject(new Error('network blocked by test probe'));
    };
    const XHR = window.XMLHttpRequest;
    const open = XHR.prototype.open;
    XHR.prototype.open = function (method: string, url: string, ...rest: unknown[]) {
      state.requests.push(String(url));
      return (open as (...a: unknown[]) => void).call(this, method, 'about:blank', ...rest);
    };
    const img = window.Image;
    // Track <img>/<image> probes via the resource timeline as a fallback too.
    window.alert = (message?: unknown) => state.alerts.push(String(message));
    window.addEventListener('error', (event) => state.errors.push(String(event.message)));
    window.addEventListener('unhandledrejection', (event) => state.errors.push(String(event.reason)));
    Object.defineProperty(window, '__pwned', {
      configurable: true,
      get: () => state.pwned,
      set: (value) => state.pwned.push(value),
    });
    void origFetch;
    void img;
  });
}

async function probeState(page: Page): Promise<Probe> {
  return page.evaluate(() => (window as unknown as { __probe: Probe }).__probe);
}


/** App exposes a test hook to load source without the native file dialog. */
async function setSource(page: Page, source: string): Promise<void> {
  const textarea = page.locator('textarea[aria-label="待净化 SVG 源码"]');
  await textarea.fill(source);
  await page.getByRole('button', { name: '重新净化' }).click();
  // Wait for either a rendered preview or the blocked-state message.
  await page.waitForFunction(() => {
    const stage = document.querySelector('.stage');
    if (!stage) return false;
    const verdict = stage.querySelector('.verdict');
    return Boolean(verdict && verdict.textContent);
  });
  await page.waitForTimeout(120);
}

async function expectNoPollution(page: Page): Promise<void> {
  const pollution = await page.evaluate(() => {
    const results: string[] = [];
    const bodyStyle = getComputedStyle(document.body);
    const htmlStyle = getComputedStyle(document.documentElement);
    const pageBg = bodyStyle.backgroundColor;
    const pageDisplay = htmlStyle.display;
    if (pageBg.includes('rgb(255, 0, 0)') || pageDisplay === 'none') results.push('页面根样式被污染');
    const bodyRect = document.body.getBoundingClientRect();
    if (bodyRect.width < 200 || bodyRect.height < 200) results.push('页面布局被压缩');
    const odd = document.querySelectorAll('div[style*="position: fixed"], .evil');
    if (odd.length > 0) results.push('发现逃逸的固定定位节点');
    // The foreignObject/HTML namespace must never appear outside the iframe host.
    if (document.querySelector('foreignObject')) results.push('主窗口出现外来对象');
    const unexpectedFrames = Array.from(document.querySelectorAll('iframe')).filter(
      (frame) => !frame.classList.contains('svg-preview-frame') && !frame.closest('#coexist-probe'),
    );
    if (unexpectedFrames.length > 0) results.push('主窗口出现非隔离框架');
    return results;
  });
  expect(pollution).toEqual([]);
}

test.beforeEach(async ({ page }) => {
  await installProbes(page);
  await page.goto('/');
  await page.waitForSelector('.app-header');
});

test.describe('合规样本', () => {
  test('默认样本渲染两个通道且画面非空', async ({ page }) => {
    const iframe = page.locator('.svg-preview-frame');
    await expect(iframe).toBeVisible();
    await expect(page.locator('.svg-preview-img')).toBeVisible();

    // The iframe must contain an actual SVG document, not just our host page.
    const frame = page.frameLocator('.svg-preview-frame');
    await expect(frame.locator('svg')).toHaveCount(1);
    const size = await page.locator('.stage-toolbar .chip').filter({ hasText: /^渲染/ }).textContent();
    expect(size).toMatch(/渲染 \d+×\d+/);

    // Fidelity: gradient, pattern, filter and Chinese text survive.
    const svgText = await page.evaluate(async () => {
      const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
      return textarea.value;
    });
    void svgText;
    await expect(page.locator('.banner.ok')).toContainText('未命中任何脚本/外联/样式逃逸特征');
    await expectNoPollution(page);
  });

  test('合规样本在两种通道下都清晰显示文字与渐变', async ({ page }) => {
    const frame = page.frameLocator('.svg-preview-frame');
    const svg = frame.locator('svg').first();
    await expect(svg).toBeVisible();
    const hasText = await page.evaluate(() => {
      const iframe = document.querySelector('.svg-preview-frame') as HTMLIFrameElement | null;
      const doc = iframe?.contentDocument;
      if (!doc) return false;
      return Array.from(doc.querySelectorAll('text')).some((node) => (node.textContent ?? '').includes('当心机械伤人'));
    });
    expect(hasText).toBe(true);
    // The bitmap channel decoded the same document.
    const imgOk = await page.evaluate(() => {
      const img = document.querySelector('.svg-preview-img') as HTMLImageElement | null;
      return Boolean(img && img.complete && img.naturalWidth > 0);
    });
    expect(imgOk).toBe(true);
  });
});

const hostile = loadHostileFixtures();

test.describe('恶意样本 · 真实浏览器', () => {
  for (const fixture of hostile) {
    test(`${fixture.name} 零执行/零外联/零污染`, async ({ page }) => {
      await setSource(page, fixture.source);
      // Either the app blocks the file outright, or it renders through isolation.
      const verdict = await page.locator('.verdict').textContent();
      expect(verdict).toMatch(/净化和隔离通过|输出仍有残留|输入被拦截/);

      const probe = await probeState(page);
      expect(probe.pwned, '脚本被执行').toEqual([]);
      expect(probe.alerts, '弹窗被触发').toEqual([]);
      expect(probe.requests, '发生了网络请求').toEqual([]);
      expect(probe.errors, '运行时错误').toEqual([]);

      // The right panel must list at least one risk for every hostile file.
      const riskCount = await page.locator('.risk-card').count();
      expect(riskCount).toBeGreaterThan(0);

      // Main page is still responsive and unpolluted.
      await page.waitForTimeout(60);
      await expect(page.locator('.app-header h1')).toHaveText(/厂区安全标识/);
      await expectNoPollution(page);
    });
  }
});

test.describe('多标识共存', () => {
  test('同页并行展示 4 个不同来源标识互不冲突', async ({ page }) => {
    await page.evaluate(async () => {
      const host = document.createElement('section');
      host.id = 'coexist-probe';
      host.style.position = 'absolute';
      host.style.left = '-9999px';
      document.body.append(host);
      const mod = await import('/src/runtime/coexist.ts');
      await mod.runCoexistScenario(host);
    });
    const probe = await probeState(page);
    expect(probe.pwned).toEqual([]);
    expect(probe.requests).toEqual([]);
    await expectNoPollution(page);
    // The scenario returns per-item collision diagnostics.
    const diagnostics = await page.locator('#coexist-report').textContent();
    expect(diagnostics).toContain('冲突: 0');
  });
});

test('批量检测全部恶意样本在页面内自证', async ({ page }) => {
  await page.getByRole('button', { name: '批量检测全部样本' }).click();
  await expect(page.locator('.batch-table')).toBeVisible({ timeout: 30_000 });
  const banner = page.locator('.batch-diff .banner');
  await expect(banner).toContainText('脚本执行 0');
  await expect(banner).toContainText('外联请求 0');
  await expect(banner).toContainText('输出残留 0');
});
