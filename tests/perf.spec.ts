import { expect } from '@playwright/test';
import { test, app, waitForAuditCount, saveArtifact } from './helpers';

test.describe('性能：4 倍 CPU 降速 + 12 份/秒改正 + 20Hz 选点', () => {
  test('连续 10 秒同步延迟 p95 ≤ 120ms，且指标可独立核对', async ({ browser }) => {
    // CDP 开启 4 倍 CPU 降速
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    await page.goto('/?noticeRate=12');
    const a = await app(page);
    await waitForAuditCount(page, 1);

    // 确认改正单按 ~12 份/秒到达
    const t0 = Date.now();
    const s0 = await a.getStore();
    const n0 = s0.noticesApplied;
    await page.waitForTimeout(3000);
    const s1 = await a.getStore();
    const rate = (s1.noticesApplied - n0) / ((Date.now() - t0) / 1000);
    expect(rate).toBeGreaterThan(8);
    expect(rate).toBeLessThan(16);

    // 预热：在相邻切片范围内游走，把热路径切片全部拉进缓存
    const center = 60_000;
    await a.clearAudit();
    for (let i = 0; i < 40; i++) {
      await a.selectAt(center + ((i * 137) % 3500) - 1750, 'warmup');
      await page.waitForTimeout(40);
    }
    await page.waitForTimeout(800);

    // 正式测量：10 秒 × 20 次/秒 = 200 次选点
    await a.clearAudit();
    const start = Date.now();
    for (let i = 0; i < 200; i++) {
      const idx = center + (i * 53) % 3000;
      void a.selectAt(idx, 'perf-20hz');
      const target = start + (i + 1) * 50;
      while (Date.now() < target) {
        await page.waitForTimeout(2);
      }
    }
    await page.waitForTimeout(1500); // 等最后一批渲染结算

    const allAudit = await a.getAudit();
    const audit = allAudit.filter((s) => s.source === 'perf-20hz');
    const store = await a.getStore();

    // 同次运行核对：每条审计的点号/版本都能在数据层独立复算
    const mismatchDetails: unknown[] = [];
    for (const s of audit) {
      const dl = await a.dataLayerAt(s.line, s.voyage, s.index);
      if (dl.pointId !== s.pointId || (s.effectiveVersion ?? 0) !== dl.version) {
        mismatchDetails.push({ sample: s, dataLayer: dl });
      }
    }
    expect(mismatchDetails.length).toBe(0);
    expect(audit.length).toBeGreaterThanOrEqual(190);

    const latencies = audit.map((s) => s.latencyMs).sort((x, y) => x - y);
    const p95 = latencies[Math.floor(latencies.length * 0.95)];
    const p99 = latencies[Math.floor(latencies.length * 0.99)];
    const mean = latencies.reduce((x, y) => x + y, 0) / latencies.length;
    const max = latencies[latencies.length - 1];

    const report = {
      conditions: { cpuThrottle: 4, noticesPerSec: 12, selectHz: 20, durationSec: 10 },
      sampleCount: audit.length,
      p95Ms: +p95.toFixed(2),
      p99Ms: +p99.toFixed(2),
      meanMs: +mean.toFixed(2),
      maxMs: +max.toFixed(2),
      thresholdP95Ms: 120,
      pass: p95 <= 120,
      noticesApplied: store.noticesApplied,
      staleDropped: store.staleDropped,
      chunksLoaded: store.chunksLoaded,
      firstSamples: audit.slice(0, 50),
    };
    saveArtifact('perf-report.json', report);
    console.log(
      JSON.stringify(
        { ...report, firstSamples: `[前 50/${audit.length} 条，全文见 perf-report.json]` },
        null,
        2,
      ),
    );

    expect(p95).toBeLessThanOrEqual(120);
    await ctx.close();
  });
});
