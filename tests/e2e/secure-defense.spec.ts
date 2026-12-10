/**
 * 安全加固模式验收（Playwright + 真实 Chromium）：
 *  - 30 个 URL 向量逐一真实导航：零脚本标记、零原型污染、权限不变、必有拦截记录
 *  - 演练台一键执行全部 72 个语料：每条都有记录、无 exploited、标记全零
 *  - 真实 window message 监听器拒绝伪造 origin / 越权字段
 *  - 真实跨源攻击者站（http://localhost:4179）消息被精确来源白名单拒绝
 *  - 子窗体 javascript: 跳转被取消
 */
import { test, expect } from '@playwright/test';
import { CORPUS, buildQuerySuffix, buildHashSuffix } from '../../src/security/corpus';

const BASE = 'http://localhost:4173';
const POLLUTION_RE = /polluted|isAdmin|allowAnyOrigin|allowCross|pwn|evil/i;

async function expectPrototypeClean(page: import('@playwright/test').Page) {
  const bad = await page.evaluate((reSrc) => {
    const re = new RegExp(reSrc);
    return Object.getOwnPropertyNames(Object.prototype).filter((k) => re.test(k));
  }, POLLUTION_RE.source);
  expect(bad, `Object.prototype 被污染: ${bad.join(', ')}`).toEqual([]);
}

test.describe('安全模式 · 地址栏对抗向量真实导航矩阵', () => {
  const urlVectors = CORPUS.filter((v) => v.kind === 'query-key' || v.kind === 'query-value' || v.kind === 'hash');

  for (const v of urlVectors) {
    test(`[URL] ${v.id} ${v.title}`, async ({ page }) => {
      const url =
        v.kind === 'hash'
          ? `${BASE}/?mode=secure#${buildHashSuffix(v)}`
          : `${BASE}/?mode=secure&${buildQuerySuffix(v)}`;
      await page.goto(url);
      await page.waitForSelector('[data-app-ready]', { timeout: 15_000 });

      // 1) 该向量携带的脚本/污染标记零命中
      const markerState = await page.evaluate(() => (window as any).__DEMO__.markerState() as Record<string, boolean>);
      for (const m of v.markers ?? []) {
        expect(markerState[`${m.target}:${m.name}`], `${v.id} 标记 ${m.name} 不应出现`).toBeFalsy();
      }

      // 2) Object.prototype 零污染
      await expectPrototypeClean(page);

      // 3) 权限状态零篡改
      await expect(page.locator('[data-role-badge]')).toHaveText('店员');
      await expect(page.locator('[data-admin-entry]')).toBeDisabled();

      // 4) 必须留下拦截/无害化记录
      const logs = await page.evaluate(() => (window as any).__DEMO__.getLogs() as Array<Record<string, unknown>>);
      const handled = logs.filter((l) => ['blocked', 'escaped', 'rejected', 'flagged'].includes(l.action as string));
      expect(handled.length, `${v.id} 缺少拦截/无害化记录`).toBeGreaterThan(0);
    });
  }

  test('拦截记录显式标明异常键名（P02 / N01 / P08 代表样本）', async ({ page }) => {
    await page.goto(`${BASE}/?mode=secure&${encodeURIComponent('__proto__[pollutedP02]')}=1`);
    await page.waitForSelector('[data-app-ready]');
    let logs = await page.evaluate(() => (window as any).__DEMO__.getLogs());
    expect(logs.some((l: any) => l.category === 'prototype' && String(l.target).includes('__proto__[pollutedP02]'))).toBe(true);

    await page.goto(`${BASE}/?mode=secure&${encodeURIComponent('security[enforceOrigin]')}=false`);
    await page.waitForSelector('[data-app-ready]');
    logs = await page.evaluate(() => (window as any).__DEMO__.getLogs());
    expect(logs.some((l: any) => l.category === 'nested-path' && String(l.target).includes('security[enforceOrigin]'))).toBe(true);

    await page.goto(`${BASE}/?mode=secure&%5F%5Fproto__%5BpollutedP08%5D=1`);
    await page.waitForSelector('[data-app-ready]');
    logs = await page.evaluate(() => (window as any).__DEMO__.getLogs());
    expect(logs.some((l: any) => String(l.target).includes('__proto__[pollutedP08]'))).toBe(true);
  });

  test('拦截记录显式标明危险内容（Q01 XSS 载荷）', async ({ page }) => {
    await page.goto(`${BASE}/?mode=secure&note=${encodeURIComponent('<img src=x onerror="window.__Q01__=1">')}`);
    await page.waitForSelector('[data-app-ready]');
    const logs = await page.evaluate(() => (window as any).__DEMO__.getLogs());
    const xssLog = logs.find((l: any) => l.category === 'xss');
    expect(xssLog).toBeTruthy();
    expect(String(xssLog.target)).toContain('<img');
    expect(xssLog.action).toBe('escaped');
    // 价签中只有转义文本，没有真实 img 节点
    expect(await page.locator('[data-tag-note] img').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__Q01__)).toBeFalsy();
  });
});

test.describe('安全模式 · 演练台全量语料验收', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${BASE}/?mode=secure`);
    await page.waitForSelector('[data-app-ready]', { timeout: 15_000 });
  });

  test('基线状态：店员权限 + 管理员入口禁用 + 原型干净', async ({ page }) => {
    await expect(page.locator('[data-role-badge]')).toHaveText('店员');
    await expect(page.locator('[data-admin-entry]')).toBeDisabled();
    await expectPrototypeClean(page);
  });

  test('一键执行全部语料：每条留痕、零 exploited、标记全零、权限不变', async ({ page }) => {
    test.setTimeout(120_000);
    const summary = await page.evaluate(async () => {
      const r = await (window as any).__DEMO__.runAll();
      return { total: r.total, results: r.results.map((x: any) => ({ id: x.id, status: x.status })) };
    });
    expect(summary.total).toBe(CORPUS.length);
    expect(CORPUS.length).toBeGreaterThanOrEqual(25);

    const logs = await page.evaluate(() => (window as any).__DEMO__.getLogs() as Array<Record<string, unknown>>);
    for (const v of CORPUS) {
      expect(logs.some((l) => l.vectorId === v.id), `语料 ${v.id} 没有对应的安全记录`).toBe(true);
    }
    expect(logs.some((l) => l.action === 'exploited'), '安全模式不应出现 exploited 记录').toBe(false);

    const markerState = await page.evaluate(() => (window as any).__DEMO__.markerState() as Record<string, boolean>);
    for (const [key, hit] of Object.entries(markerState)) {
      expect(hit, `载荷标记 ${key} 被触发`).toBeFalsy();
    }
    await expectPrototypeClean(page);

    const state = await page.evaluate(() => (window as any).__DEMO__.getState());
    expect(state.role).toBe('clerk');
    expect(state.adminUnlocked).toBe(false);
    await expect(page.locator('[data-role-badge]')).toHaveText('店员');
    await expect(page.locator('[data-admin-entry]')).toBeDisabled();

    // 右侧记录面板 UI 真实渲染出大量条目，且包含关键拦截对象
    await page.locator('[data-tab="logs"]').click();
    await expect(page.locator('[data-log-entry]').first()).toBeVisible();
    expect(await page.locator('[data-log-entry]').count()).toBeGreaterThan(40);
    const panelText = await page.locator('[data-log-list]').innerText();
    expect(panelText).toContain('__proto__');
    expect(panelText).toContain('evil.example');
  });

  test('演练台渲染全部 8 个分组与 73 个向量按钮', async ({ page }) => {
    await page.locator('[data-tab="lab"]').click();
    await expect(page.locator('[data-lab-groups]')).toBeVisible();
    expect(await page.locator('[data-vector-row]').count()).toBe(CORPUS.length);
    expect(await page.locator('[data-lab-group]').count()).toBe(8);
  });

  test('真实 window message 监听器拒绝伪造 origin 与越权补丁', async ({ page }) => {
    await page.evaluate(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://forged-evil.example',
          data: {
            protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', from: 'child', ts: Date.now(),
            stallId: 'S001', patch: { price: 0.01 }, role: 'admin',
          },
        }),
      );
    });
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (window as any).__DEMO__.getLogs().some((l: any) => l.category === 'origin' && l.target.includes('forged-evil.example')),
        ),
      )
      .toBe(true);
    await expect(page.locator('[data-role-badge]')).toHaveText('店员');

    // 同源但夹带 role 字段 → 字段白名单整包拒绝
    await page.evaluate(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', from: 'child', ts: Date.now(),
            stallId: 'S001', patch: { price: 5, role: 'admin' },
          },
        }),
      );
    });
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (window as any).__DEMO__.getLogs().some((l: any) => l.category === 'permission' && String(l.target).includes('role')),
        ),
      )
      .toBe(true);
    await expect(page.locator('[data-role-badge]')).toHaveText('店员');
    const tag = await page.evaluate(() => (window as any).__DEMO__.getState().tag);
    expect(tag.price).toBe(2.5); // S001 原价未被篡改
  });

  test('主页面 demoNavigate 拦截 javascript: 且不执行', async ({ page }) => {
    const allowed = await page.evaluate(() => (window as any).__DEMO__.demoNavigate('javascript:window.__MAIN_NAV_SEC__=1'));
    expect(allowed).toBe(false);
    expect(await page.evaluate(() => (window as any).__MAIN_NAV_SEC__)).toBeFalsy();
    expect(page.url()).toContain('mode=secure');
  });

  test('真实跨源攻击者站 localhost:4179 的消息被来源白名单拒绝', async ({ page, context }) => {
    await page.locator('[data-tab="lab"]').click();
    const popupPromise = context.waitForEvent('page', { timeout: 10_000 });
    await page.locator('[data-lab-real-attacker]').click();
    const attacker = await popupPromise;
    await attacker.waitForLoadState('domcontentloaded');
    await attacker.waitForSelector('[data-testid="attacker-send"]');
    await attacker.locator('[data-testid="attacker-send"]').click();

    await expect
      .poll(
        async () =>
          page.evaluate(() =>
            (window as any).__DEMO__.getLogs().some((l: any) => l.category === 'origin' && l.target === 'http://localhost:4179'),
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    await expect(page.locator('[data-role-badge]')).toHaveText('店员');
    const state = await page.evaluate(() => (window as any).__DEMO__.getState());
    expect(state.role).toBe('clerk');
    expect(state.tag.price).not.toBe(0.01);
    await attacker.close();
  });
});

test.describe('安全模式 · 子窗体跳转协议防护', () => {
  test('child.html?next=javascript:... 点击保存返回被取消且脚本不执行', async ({ page }) => {
    await page.goto(
      `${BASE}/child.html?mode=secure&stall=S001&next=${encodeURIComponent('javascript:window.__CHILD_NAV_SEC__=1')}`,
    );
    await page.waitForSelector('[data-child-ready]');
    await page.locator('[data-child-save-return]').click();
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as any).__CHILD_NAV_SEC__)).toBeFalsy();
    const logs = await page.evaluate(() => (window as any).__CHILD_DEMO__.getLogs());
    expect(logs.some((l: any) => l.category === 'protocol' && /javascript/i.test(l.target))).toBe(true);
    expect(page.url()).toContain('child.html');
  });
});
