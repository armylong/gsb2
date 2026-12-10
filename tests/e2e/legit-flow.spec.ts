/**
 * 安全加固模式 · 合法业务 100% 无损回归：
 * 中文摊位查询 / 品类筛选 / 含特殊符号备注 / 参数链接分享往返 /
 * iframe 嵌套子窗体与独立弹窗的合法 postMessage 同步。
 */
import { test, expect } from '@playwright/test';
import { STALLS } from '../../src/shared/data';
import { escapeHtml } from '../../src/shared/dom';

const BASE = 'http://localhost:4173';

test.describe('安全模式 · 常规业务无损', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${BASE}/?mode=secure`);
    await page.waitForSelector('[data-app-ready]', { timeout: 15_000 });
  });

  test('中文关键词与品类筛选正常', async ({ page }) => {
    await page.locator('[data-search-input]').fill('猪肉');
    await expect(page.locator('.stall-item')).toHaveCount(1);
    await expect(page.locator('[data-stall-id="S003"] .stall-item__name')).toHaveText('黑土猪肉档');

    await page.locator('[data-search-clear]').click();
    await page.locator('[data-category="水产"]').click();
    await expect(page.locator('.stall-item')).toHaveCount(2); // S005 海港水产铺 + S006 清江鱼摊

    await page.locator('[data-category="全部"]').click();
    await page.locator('[data-search-input]').fill('荔枝');
    await expect(page.locator('[data-stall-id="S007"]')).toBeVisible();
    await expect(page.locator('.stall-item')).toHaveCount(1);
  });

  test('含 < > & 引号等特殊符号的合法备注原样无损且被转义', async ({ page }) => {
    await page.locator('[data-stall-id="S003"]').click();
    const expected = STALLS.find((s) => s.id === 'S003')!.note;

    const noteText = await page.locator('[data-tag-note]').textContent();
    expect(noteText).toBe(expected);
    // 浏览器序列化文本节点 innerHTML 时会把 & 实体化为 &amp;（引号在文本上下文无需实体）；
    // 关键安全性质：无任何子节点（注入标签）、无裸尖括号。
    const noteHtml = await page.locator('[data-tag-note]').innerHTML();
    expect(noteHtml).toContain('&amp;');
    expect(noteHtml).not.toContain('<');
    expect(await page.locator('[data-tag-note]').evaluate((el) => el.childElementCount)).toBe(0);
    // 不存在被注入的节点
    expect(await page.locator('[data-tag-note] img, [data-tag-note] script, [data-tag-note] svg').count()).toBe(0);
  });

  test('转义编码器对 & < > " \' ` 全部编码（模板安全底座）', () => {
    const escaped = escapeHtml('a&b<c>d"e\'f`g');
    expect(escaped).toBe('a&amp;b&lt;c&gt;d&quot;e&#39;f&#96;g');
  });

  test('参数链接分享：复制链接打开后摊位与特殊备注完整还原', async ({ page, context }) => {
    await page.locator('[data-stall-id="S003"]').click();
    const expected = STALLS.find((s) => s.id === 'S003')!.note;
    const shareUrl = await page.evaluate(() => (window as any).__DEMO__.buildShareUrl() as string);
    expect(shareUrl).toContain('mode=secure');
    expect(shareUrl).toContain('stall=S003');

    const page2 = await context.newPage();
    const errors: string[] = [];
    page2.on('pageerror', (e) => errors.push(String(e)));
    await page2.goto(shareUrl);
    await page2.waitForSelector('[data-app-ready]');

    const state = await page2.evaluate(() => (window as any).__DEMO__.getState());
    expect(state.selectedId).toBe('S003');
    const noteText = await page2.locator('[data-tag-note]').textContent();
    expect(noteText).toBe(expected);
    expect(errors).toEqual([]);
    await page2.close();
  });

  test('合法 hash 分享路由 #/stall/S007 正确定位（含同文档 hashchange）', async ({ page }) => {
    // beforeEach 已打开无 hash 的安全页；这里改为仅片段不同的 URL，触发同文档 hashchange
    await page.goto(`${BASE}/?mode=secure#/stall/S007`);
    await page.waitForSelector('[data-app-ready]');
    await expect
      .poll(async () => page.evaluate(() => (window as any).__DEMO__.getState().selectedId), { timeout: 5_000 })
      .toBe('S007');
    await expect(page.locator('[data-tag-product]')).toHaveText('桂味荔枝');
  });

  test('iframe 嵌套子窗体：下行回填 + 上行改价/特殊备注同步无损', async ({ page }) => {
    const frame = page.frameLocator('[data-child-frame]');
    await frame.locator('[data-child-ready]').waitFor({ timeout: 15_000 });

    // 主页面握手后下行 S001 价签，子窗体表单已回填
    await expect(frame.locator('[data-f-stall]')).toHaveValue('S001');
    await expect(frame.locator('[data-f-price]')).toHaveValue('2.5');
    await expect(frame.locator('[data-f-product]')).toHaveValue('上海青（青菜）');

    await frame.locator('[data-f-price]').fill('6.66');
    await frame.locator('[data-f-note]').fill('iframe 同步备注：<菜> & 特价 "双引号"');
    await frame.locator('[data-child-send]').click();

    await expect
      .poll(async () => page.evaluate(() => (window as any).__DEMO__.getState().tag.price), { timeout: 8_000 })
      .toBe(6.66);
    const note = await page.locator('[data-tag-note]').textContent();
    expect(note).toBe('iframe 同步备注：<菜> & 特价 "双引号"');

    // 主页面记录了合法通信
    const logs = await page.evaluate(() => (window as any).__DEMO__.getLogs());
    expect(logs.some((l: any) => l.action === 'info' && String(l.target).includes('TAG_UPDATE S001'))).toBe(true);
    // 子窗体连接状态点亮
    await expect(page.locator('[data-child-conn]')).toHaveClass(/is-on/);
  });

  test('独立弹窗子窗体：编辑同步主页面且角色不受消息影响', async ({ page, context }) => {
    const popupPromise = context.waitForEvent('page', { timeout: 10_000 });
    await page.locator('[data-open-popup]').click();
    const child = await popupPromise;
    await child.waitForSelector('[data-child-ready]');
    await expect(child.locator('[data-f-price]')).toHaveValue('2.5');

    await child.locator('[data-f-price]').fill('8.88');
    await child.locator('[data-f-unit]').fill('元/箱');
    await child.locator('[data-child-send]').click();

    await expect
      .poll(async () => page.evaluate(() => (window as any).__DEMO__.getState().tag.price), { timeout: 8_000 })
      .toBe(8.88);
    await expect(page.locator('[data-tag-unit]')).toHaveText('元/箱');
    await expect(page.locator('[data-role-badge]')).toHaveText('店员');

    // 弹窗自身日志包含同步记录
    const childLogs = await child.evaluate(() => (window as any).__CHILD_DEMO__.getLogs());
    expect(childLogs.some((l: any) => String(l.target).includes('TAG_UPDATE S001'))).toBe(true);
    await child.close();
  });

  test('主页面推送价签到子窗体按钮可用且无页面异常', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const frame = page.frameLocator('[data-child-frame]');
    await frame.locator('[data-child-ready]').waitFor({ timeout: 15_000 });
    await page.locator('[data-push-child]').click();
    await page.waitForTimeout(300);
    await expect(frame.locator('[data-f-price]')).toHaveValue('2.5');
    expect(errors).toEqual([]);
  });
});
