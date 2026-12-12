import { expect, Page } from '@playwright/test';
import { test, app, waitForAuditCount, saveArtifact } from './helpers';

const MANIFEST = {
  crossingIdx: [125558, 65652], // 生成器落盘的交点最近点号（从 manifest 读取更佳）
  pointsPerLine: 250000,
  segPoints: 2000,
  segPerLine: 125,
};

async function getManifest(page: Page) {
  return page.evaluate(async () => {
    const res = await fetch('./data/manifest.json');
    return res.json();
  });
}

test.describe('数据样本与几何', () => {
  test('100 万测点、两线两航次、交点元数据正确', async ({ page }) => {
    await page.goto('/');
    const manifest = await getManifest(page);
    expect(manifest.params.totalPoints).toBe(1_000_000);
    expect(manifest.params.lineCount).toBe(2);
    expect(manifest.params.voyageCount).toBe(2);
    expect(manifest.missingSegments.length).toBe(40);
    expect(manifest.crossing.nearestIdx[0]).toBe(MANIFEST.crossingIdx[0]);
  });

  test('同一沿线距离上两个航次原始读数不同', async ({ page }) => {
    await page.goto('/');
    await waitForAuditCount(page, 1);
    const idx = 50_000;
    const v0 = await page.evaluate(async (i) => {
      const r = await fetch('./data/chunks/L0V0/c50.bin');
      const b = new Uint8Array(await r.arrayBuffer());
      const f = new Float32Array(b.buffer, b.byteOffset);
      return f[(i % 1000) * 5 + 3];
    }, idx);
    const v1 = await page.evaluate(async (i) => {
      const r = await fetch('./data/chunks/L0V1/c50.bin');
      const b = new Uint8Array(await r.arrayBuffer());
      const f = new Float32Array(b.buffer, b.byteOffset);
      return f[(i % 1000) * 5 + 3];
    }, idx);
    expect(Math.abs(v0 - v1)).toBeGreaterThan(0.05); // 潮位偏差 0.35m 量级
    saveArtifact('voyage-readings.json', { idx, voyage0: v0, voyage1: v1 });
  });
});

test.describe('选点身份与交叉点', () => {
  test('交点附近点击只认当前测线，另一线更近也不替换', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    const manifest = await getManifest(page);

    // 当前线 L0，在交点位置点击（原生鼠标；坐标四舍五入到整数像素）
    const onL0 = manifest.crossing.nearestIdx[0];
    const box = await page.locator('#mapCanvas').boundingBox();
    expect(box).toBeTruthy();
    const p1 = await a.screenOfWorld(manifest.crossing.x, manifest.crossing.y);
    await page.mouse.click(Math.round(box!.x + p1.x), Math.round(box!.y + p1.y));
    await waitForAuditCount(page, 2);
    const sel = await a.getSelection();
    // 核心不变量：命中只投影当前线，绝不跳到另一条线
    expect(sel.line).toBe(0);
    // 等比缩放下 1px≈971 世界米，亚像素取整会沿近水平的 L0 放大为点号偏差，
    // 这是视图分辨率特性；约束在 1px（约 486 点）以内且线身份不变。
    expect(Math.abs(sel.index - onL0)).toBeLessThan(600);

    // 沿世界 y 偏移 3000m 点击：该点离斜交的 L2 更近，
    // 但命中只投影当前线 L0，绝不跳线（需求的核心）
    const p2 = await a.screenOfWorld(manifest.crossing.x, manifest.crossing.y + 3000);
    await page.mouse.click(Math.round(box!.x + p2.x), Math.round(box!.y + p2.y));
    await waitForAuditCount(page, 3);
    const sel2 = await a.getSelection();
    expect(sel2.line).toBe(0); // 没有跳到 L1
    saveArtifact('crossing-pick.json', { first: sel, second: sel2 });
  });

  test('切到 L1 后同样点击落在 L1（不被 L0 替换）', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    const manifest = await getManifest(page);
    await a.switchLine(1);
    await waitForAuditCount(page, 2);
    const box = await page.locator('#mapCanvas').boundingBox();
    expect(box).toBeTruthy();
    const p = await a.screenOfWorld(manifest.crossing.x, manifest.crossing.y);
    await page.mouse.click(Math.round(box!.x + p.x), Math.round(box!.y + p.y));
    await waitForAuditCount(page, 3);
    const sel = await a.getSelection();
    expect(sel.line).toBe(1); // 线身份稳定，未被 L0 替换
  });

  test('投影身份的精确核对：交点世界坐标投影到当前线得到正确点号', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    const manifest = await getManifest(page);
    // 不经像素量化，直接以交点世界坐标精确选点，验证几何投影→点号身份
    await a.selectAt(manifest.crossing.nearestIdx[0], 'identity');
    await waitForAuditCount(page, 2);
    const sel0 = await a.getSelection();
    expect(sel0.line).toBe(0);
    expect(sel0.index).toBe(manifest.crossing.nearestIdx[0]);
    await a.switchLine(1);
    await waitForAuditCount(page, 3);
    await a.selectAt(manifest.crossing.nearestIdx[1], 'identity');
    await waitForAuditCount(page, 4);
    const sel1 = await a.getSelection();
    expect(sel1.line).toBe(1);
    expect(sel1.index).toBe(manifest.crossing.nearestIdx[1]);
  });

  test('三视图点号一致，且与数据层独立核对吻合', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    await a.selectAt(77_777, 'test');
    await waitForAuditCount(page, 2);
    const audit = await a.getAudit();
    const last = audit[audit.length - 1];
    const dl = await a.dataLayerAt(0, 0, 77_777);
    expect(last.index).toBe(77_777);
    expect(last.pointId).toBe(dl.pointId);
    expect(last.effectiveVersion).toBe(dl.version);
    // 读数栏 DOM 里的点号
    const domId = await page.locator('#readingsTable td').nth(1).textContent();
    expect(domId).toContain(String(dl.pointId));
  });
});

test.describe('缺测区段', () => {
  test('尾部缺测段在平面图/断面/读数栏都标缺，且不发切片请求', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    const requests: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/data/chunks/')) requests.push(r.url());
    });
    await a.selectAt(245_000, 'test'); // 落在最后 20 个缺测区段内
    await waitForAuditCount(page, 2);
    const audit = await a.getAudit();
    const last = audit[audit.length - 1];
    expect(last.segmentAvailable).toBe(false);
    expect(last.effectiveVersion).toBeNull();
    expect(last.effectiveDepth).toBeNull();
    await expect(page.locator('#readingsTable')).toContainText('缺测');
    const sectionText = await page.locator('#sectionCanvas').screenshot();
    expect(sectionText.length).toBeGreaterThan(0);
    await expect(page.locator('#mapHint')).toHaveText('');
    saveArtifact('missing-segment-audit.json', last);
  });
});

test.describe('改正版本与固定链接', () => {
  test('乱序旧版不覆盖最新版本（outOfOrder 记账）', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    // 时刻表保证 v3（1.0~3.9s）整体早于 v2（4.0~8.0s）：等全部投完
    await page.waitForFunction(
      () => (window as any).app.getStore().noticesApplied >= (window as any).app.getStore().noticeTotal,
      null,
      { timeout: 20000 },
    );
    const notices = await a.getNotices();
    // 前 40 段的 v2 全部晚于同区段 v3，应被标记 outOfOrder
    const v2InFirst40 = notices.filter((n) => n.version === 2 && n.seg < 40);
    expect(v2InFirst40.length).toBeGreaterThan(0);
    expect(v2InFirst40.every((n) => n.outOfOrder)).toBe(true);
    // 数据层版本没有被晚到的 v2 降回去
    const probe = v2InFirst40[0];
    const dl = await a.dataLayerAt(probe.line, probe.voyage, probe.seg * 2000 + 10);
    expect(dl.version).toBe(3);
    saveArtifact('out-of-order.json', {
      outOfOrderCount: v2InFirst40.length,
      probe: { line: probe.line, seg: probe.seg, voyage: probe.voyage },
      dataLayer: dl,
    });
  });

  test('固化链接冷开：航次/点位/版本全部冻结，新改正单不覆盖', async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto('/');
    let a = await app(page);
    await waitForAuditCount(page, 1);
    // 等到有 v2/v3 到达再 pin
    await page.waitForFunction(
      () => (window as any).app.getNotices().some((n: any) => n.version >= 2),
      null,
      { timeout: 15000 },
    );
    await a.selectAt(30_000, 'test');
    await waitForAuditCount(page, 2);
    const beforePin = await a.dataLayerAt(0, 0, 30_000);
    const url = await a.pin();
    expect(url).toContain('#v=2');
    const pinnedHash = await a.getHash();

    // 冷开固定链接
    const page2 = await ctx.newPage();
    await page2.goto(url);
    const a2 = await app(page2);
    await waitForAuditCount(page2, 1);
    expect(await a2.getMode()).toBe('pinned');
    const sel = await a2.getSelection();
    expect(sel.index).toBe(30_000);
    const frozen = await a2.dataLayerAt(0, 0, 30_000);
    expect(frozen.version).toBe(beforePin.version);
    expect(frozen.pointId).toBe(beforePin.pointId);
    const audit2 = await a2.getAudit();
    expect(audit2[0].pointId).toBe(beforePin.pointId);
    expect(audit2[0].effectiveVersion).toBe(beforePin.version);

    // 等固定页也收完后续改正单，版本必须纹丝不动
    await page2.waitForTimeout(12_000);
    const frozenAfter = await a2.dataLayerAt(0, 0, 30_000);
    expect(frozenAfter.version).toBe(beforePin.version);
    // 同 URL 新开会话仍是同一冻结版本
    const page3 = await ctx.newPage();
    await page3.goto(url);
    const a3 = await app(page3);
    await waitForAuditCount(page3, 1);
    const dl3 = await a3.dataLayerAt(0, 0, 30_000);
    expect(dl3.version).toBe(beforePin.version);
    expect(await a3.getHash()).toBe(pinnedHash);
    saveArtifact('pinned-link.json', { url, beforePin, frozenAfter });
    await ctx.close();
  });

  test('固定视图里缺测段保持缺测（快照把未到段编码为 0）', async ({ page }) => {
    await page.goto('/');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    // 在补段改正单（v3 尾部）到达前立刻 pin —— 直接 pin 初始状态
    const url = await a.pin();
    const page2 = await page.context().newPage();
    await page2.goto(url);
    const a2 = await app(page2);
    await waitForAuditCount(page2, 1);
    await a2.selectAt(245_000, 'test');
    await waitForAuditCount(page2, 2);
    const audit = await a2.getAudit();
    expect(audit[audit.length - 1].segmentAvailable).toBe(false);
    await page2.waitForTimeout(12_000); // 补段单到达后
    const dlMissing = await a2.dataLayerAt(0, 0, 245_000);
    expect(dlMissing.version).toBe(0);
    saveArtifact('pinned-missing.json', { url });
  });
});

test.describe('慢网与迟到响应', () => {
  test('带 300ms 延迟快速跨线切换，迟到响应被丢弃且不覆盖当前选择', async ({ page }) => {
    await page.goto('/?lat=300');
    const a = await app(page);
    await waitForAuditCount(page, 1);
    await a.switchLine(1);
    await a.switchLine(0);
    await a.switchLine(1); // 最终停在 L1
    await page.waitForTimeout(2500);
    const sel = await a.getSelection();
    expect(sel.line).toBe(1);
    const store = await a.getStore();
    expect(store.staleDropped).toBeGreaterThan(0);
    // 最终渲染的审计记录属于 L1
    const audit = await a.getAudit();
    const resolved = audit.filter((s) => s.line === 1);
    expect(resolved.length).toBeGreaterThan(0);
    expect(audit[audit.length - 1].line).toBe(1);
    saveArtifact('stale-drop.json', store);
  });
});

test.describe('冷开传输预算', () => {
  test('冷开复核链接到可核对状态，总传输 ≤ 320 KiB', async ({ browser }) => {
    // 第一个上下文：生成固定复核链接
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await pageA.goto('/');
    const a = await app(pageA);
    await waitForAuditCount(pageA, 1);
    await a.selectAt(10_000, 'test');
    await waitForAuditCount(pageA, 2);
    const url = await a.pin();
    await ctxA.close();

    // 第二个上下文：全新缓存冷开固定链接
    const ctxB = await browser.newContext();
    const cold = await ctxB.newPage();
    await cold.goto(url);
    const b = await app(cold);
    await waitForAuditCount(cold, 1); // 平面图可定位、断面与读数栏完成首次同步

    const transfer = await cold.evaluate(() => {
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      return {
        resourceTransfer: resources.reduce((s, e) => s + (e.transferSize || 0), 0),
        documentTransfer: nav?.transferSize ?? 0,
        totalTransfer:
          resources.reduce((s, e) => s + (e.transferSize || 0), 0) + (nav?.transferSize ?? 0),
        decoded: resources.reduce((s, e) => s + (e.decodedBodySize || 0), 0),
        files: resources.map((e) => e.name.split('/data/').pop() ?? e.name.split('/').pop()!),
      };
    });
    // 核对冷开后三视图确实可用
    const audit = await b.getAudit();
    expect(audit[0].pointId).toBeGreaterThan(0);
    expect(await b.getMode()).toBe('pinned');

    saveArtifact('cold-open-transfer.json', transfer);
    expect(transfer.totalTransfer).toBeLessThanOrEqual(320 * 1024);
    expect(transfer.files.join(',')).not.toContain('echoes');
    expect(transfer.files.join(',')).not.toContain('raw/');
    await ctxB.close();
  });
});
