// 核对 6: 4 倍 CPU 降速, 局部细图持续到达, 连续 10s 拖动/缩放(20 次/s)。
// 测量每次输入 -> 该侧视图实际重绘完成 的延迟, 要求 >=95% 在 120ms 内。
import { freshContext, resetServer, BASE } from "../lib/env.mjs";
import { pct } from "../lib/truth.mjs";

const SAMPLES = 200;       // 20/s * 10s
const INTERVAL_MS = 50;
const BUDGET_MS = 120;

export async function testInteractionPerf() {
  await resetServer();
  const ctx = await freshContext({ cpuThrottle: 4 });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__proof !== undefined);

  // 启动服务端补扫到达, 让细图在交互期间持续到达
  await page.evaluate(() => window.__proof.setArrivals(true));
  // 缩放到能看到细图 pending 的层级, 并把视图放到 B 的覆盖区内
  await page.evaluate(() => {
    const { setView } = window.__proof;
    setView("left", 6000, 4000, 1.2);
    setView("right", 6000, 4000, 1.2);
  });
  await page.waitForTimeout(500);

  const metrics = await page.evaluate(async ({ SAMPLES, INTERVAL_MS, BUDGET_MS }) => {
    const { paneL, paneR, pan, zoom, waitBothPainted } = window.__proof;
    // 独立的长任务观测(浏览器原生 Long Tasks API), 与帧计时交叉印证
    const longTasks = [];
    try {
      const po = new PerformanceObserver(list => {
        for (const e of list.getEntries()) longTasks.push(e.duration);
      });
      po.observe({ entryTypes: ["longtask"] });
    } catch { /* 不支持则忽略 */ }
    const drawCosts = [];
    const samples = [];
    const start = performance.now();
    for (let i = 0; i < SAMPLES; i++) {
      const t0 = performance.now();
      const side = i % 2 === 0 ? "left" : "right";
      const fl = paneL.frameCount, fr = paneR.frameCount;
      if (i % 4 === 3) {
        zoom(side, i % 8 === 3 ? 1.12 : 0.9);
      } else {
        const dir = i % 2 ? 1 : -1;
        pan(side, 18 * dir, 10 * (i % 3 - 1));
      }
      // 严格口径: 等"两侧"视图都完成一次实际重绘(联动一起跟上)
      await waitBothPainted(fl, fr);
      const t1 = performance.now();
      samples.push({
        i, side, latency: t1 - t0,
        paintedL: paneL.frameCount > fl, paintedR: paneR.frameCount > fr,
      });
      const elapsed = performance.now() - start;
      const wait = (i + 1) * INTERVAL_MS - elapsed;
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
    }
    const lat = samples.map(s => s.latency).sort((a, b) => a - b);
    const within = samples.filter(s => s.latency <= BUDGET_MS).length;
    const p = q => lat[Math.min(lat.length - 1, Math.floor(q / 100 * lat.length))];
    longTasks.sort((a, b) => a - b);
    return {
      durationMs: performance.now() - start,
      samples: samples.length,
      paintedBoth: samples.every(s => s.paintedL && s.paintedR),
      within120: within,
      ratio: within / samples.length,
      p50: p(50), p90: p(90), p95: p(95), p99: p(99), max: lat[lat.length - 1],
      mean: lat.reduce((a, b) => a + b, 0) / lat.length,
      longTaskCount: longTasks.length,
      longTaskMaxMs: longTasks.length ? longTasks[longTasks.length - 1] : 0,
    };
  }, { SAMPLES, INTERVAL_MS, BUDGET_MS });

  // 交互期间确认存在"只有粗图"的 pending 读数仍对得上(联动点一致)
  const consistency = await page.evaluate(() => {
    const { paneL, paneR, readout } = window.__proof;
    const art = { x: 12000, y: 8000 };
    paneL.cursorArt = art; paneR.cursorArt = art;
    const rl = readout("left", art.x, art.y);
    const rr = readout("right", art.x, art.y);
    // 两侧图纸坐标必须一致(同一处), 即便右侧是 pending 粗图
    return {
      sameArt: rl.art.x === rr.art.x && rl.art.y === rr.art.y,
      leftState: rl.tileState, rightState: rr.tileState,
      rightCovered: rr.covered,
    };
  });

  await page.evaluate(() => window.__proof.setArrivals(false));
  await ctx.close();

  const pass = metrics.ratio >= 0.95 && metrics.paintedBoth && consistency.sameArt;
  return {
    name: "4x降速交互延迟(20/s x 10s)",
    pass,
    metrics: {
      cpuThrottle: 4, samples: metrics.samples,
      durationMs: Math.round(metrics.durationMs),
      targetRatePerSec: 20,
      within120ms: metrics.within120, withinRatio: +metrics.ratio.toFixed(4),
      p50: +metrics.p50.toFixed(2), p90: +metrics.p90.toFixed(2),
      p95: +metrics.p95.toFixed(2), p99: +metrics.p99.toFixed(2),
      max: +metrics.max.toFixed(2), mean: +metrics.mean.toFixed(2),
      bothPanesPaintedEveryInput: metrics.paintedBoth,
      pendingCoarseAligned: consistency.sameArt,
      rightStateAtProbe: consistency.rightState,
      nativeLongTasks: metrics.longTaskCount,
      nativeLongTaskMaxMs: +metrics.longTaskMaxMs.toFixed(2),
    },
  };
}
