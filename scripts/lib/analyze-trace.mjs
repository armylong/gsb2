// CDP Trace 事件分析：从 Chrome devtools.timeline 原始事件中提取
// 布局/样式/绘制耗时、Paint 裁剪区域与长任务，并结合页面内 rAF 监测环
// 把长帧归因到颜色条重绘或抽屉滚动联动。

export function percentile(sortedAsc, p) {
  if (!sortedAsc.length) return 0;
  const idx = Math.min(sortedAsc.length - 1, Math.floor((p / 100) * sortedAsc.length));
  return sortedAsc[idx];
}

export function summarizeFrames(frames) {
  const dts = frames.map((f) => f.dt).filter((d) => Number.isFinite(d)).sort((a, b) => a - b);
  const n = dts.length;
  if (!n) {
    return { count: 0, spanMs: 0, fps: 0, meanMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0, jankFrames: 0, longFrames: 0, severeFrames: 0, longFrameList: [] };
  }
  const spanMs = frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
  const sum = dts.reduce((a, b) => a + b, 0);
  const longFrameList = frames
    .filter((f) => f.dt >= 50)
    .map((f) => ({ t: Math.round(f.t * 10) / 10, dt: f.dt }));
  return {
    count: n,
    spanMs: Math.round(spanMs),
    fps: spanMs > 0 ? Math.round((n - 1) / (spanMs / 1000)) : 0,
    meanMs: Math.round((sum / n) * 100) / 100,
    p50Ms: Math.round(percentile(dts, 50) * 100) / 100,
    p95Ms: Math.round(percentile(dts, 95) * 100) / 100,
    p99Ms: Math.round(percentile(dts, 99) * 100) / 100,
    maxMs: Math.round(dts[dts.length - 1] * 100) / 100,
    jankFrames: dts.filter((d) => d > 33.3).length,
    longFrames: dts.filter((d) => d >= 50).length,
    severeFrames: dts.filter((d) => d >= 100).length,
    longFrameList,
  };
}

const TRACE_NAMES = [
  'Layout',
  'UpdateLayoutTree',
  'Paint',
  'PaintImage',
  'CompositeLayers',
  'RasterTask',
  'RunTask',
  'EventDispatch',
  'FireAnimationFrame',
  'TimerFire',
  'LayoutInvalidation',
  'PrePaint',
  'ScheduleStyleRecalculation',
];

// 视口与抽屉几何（采集时 Emulation 固定 1440x900，抽屉宽 460 贴右）
export const VIEWPORT = { w: 1440, h: 900, drawerX: 1440 - 460 };

// Paint 事件的 clip 是 8 个数的四边形 [x0,y0, x1,y1, x2,y2, x3,y3]；
// content-visibility 跳过的节点会给 ±8388608 哨兵值。
function parseQuad(clip) {
  if (!Array.isArray(clip) || clip.length < 8) return null;
  const pts = [];
  for (let i = 0; i < 8; i += 2) {
    const x = clip[i];
    const y = clip[i + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    pts.push([x, y]);
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  const sentinel = Math.abs(minX) > 1e6 || Math.abs(minY) > 1e6 || Math.abs(maxX) > 1e6;
  return {
    quad: clip.map((v) => Math.round(v * 100) / 100),
    rect: { x: Math.round(minX), y: Math.round(minY), w: Math.round(maxX - minX), h: Math.round(maxY - minY) },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    unbounded: sentinel,
  };
}

// 优先按节点名归类绘制区域，坐标中心作为辅助
export function regionForPaint(nodeName, parsed) {
  const n = nodeName || '';
  if (/^#document$|^HTML$|^BODY$/i.test(n)) return 'chrome';
  if (/drawer|doc-section|doc-figure|progress|doc-table|doc-callout/i.test(n)) return 'drawer';
  if (/color-canvas|spectro|stage-card/i.test(n)) return 'stage';
  if (parsed && !parsed.unbounded && parsed.center.x >= VIEWPORT.drawerX - 8) return 'drawer';
  if (parsed && !parsed.unbounded && parsed.center.x > 140 && parsed.center.x < 1300 && parsed.center.y > 180 && parsed.center.y < 760) return 'stage';
  return 'chrome';
}

export function analyzeTrace(events) {
  const agg = {};
  for (const name of TRACE_NAMES) agg[name] = { count: 0, totalMs: 0, maxMs: 0 };

  const paints = [];
  const paintByNode = new Map();
  const longSlices = [];
  let layoutDirtySum = 0;
  let layoutObjectsSum = 0;
  let styleElementSum = 0;
  let layoutEventsWithData = 0;

  for (const e of events) {
    if (e.ph !== 'X' && e.ph !== 'B' && e.ph !== 'I') continue;
    const name = e.name;
    const durUs = e.dur || 0;
    if (agg[name] && (e.ph === 'X' || e.ph === 'B')) {
      const ms = durUs / 1000;
      agg[name].count += 1;
      agg[name].totalMs += ms;
      if (ms > agg[name].maxMs) agg[name].maxMs = ms;
    }

    if (name === 'Layout' && e.ph === 'X') {
      const bd = e.args?.beginData || e.args?.data || {};
      if (bd.dirtyObjects != null) {
        layoutDirtySum += bd.dirtyObjects;
        layoutObjectsSum += bd.totalObjects || 0;
        layoutEventsWithData += 1;
      }
      if (durUs / 1000 >= 8) {
        longSlices.push({
          name,
          durMs: Math.round((durUs / 1000) * 100) / 100,
          dirtyObjects: bd.dirtyObjects ?? null,
          totalObjects: bd.totalObjects ?? null,
        });
      }
    }

    if (name === 'UpdateLayoutTree' && e.ph === 'X') {
      const bd = e.args?.beginData || e.args?.data || {};
      if (bd.elementCount != null) styleElementSum += bd.elementCount;
      if (durUs / 1000 >= 8) {
        longSlices.push({ name, durMs: Math.round((durUs / 1000) * 100) / 100, elementCount: bd.elementCount ?? null });
      }
    }

    if (name === 'Paint' && (e.ph === 'X' || e.ph === 'I')) {
      const data = e.args?.data || e.args || {};
      const parsed = parseQuad(data.clip);
      const nodeName = data.nodeName || '';
      const region = regionForPaint(nodeName, parsed);
      const durMs = Math.round((durUs / 1000) * 100) / 100;
      const rec = {
        ts: e.ts,
        durMs,
        nodeName,
        nodeId: data.nodeId ?? null,
        layerId: data.layerId ?? null,
        region,
        parsed,
      };
      paints.push(rec);

      if (!paintByNode.has(nodeName)) {
        paintByNode.set(nodeName, { nodeName, region, count: 0, totalMs: 0, maxMs: 0, sampleClip: parsed ? parsed.quad : null });
      }
      const pn = paintByNode.get(nodeName);
      pn.count += 1;
      pn.totalMs += durMs;
      if (durMs > pn.maxMs) pn.maxMs = durMs;
    }

    if (
      e.ph === 'X' &&
      durUs >= 33000 &&
      ['RunTask', 'EventDispatch', 'FireAnimationFrame', 'TimerFire', 'Paint', 'CompositeLayers'].includes(name)
    ) {
      longSlices.push({
        name,
        durMs: Math.round((durUs / 1000) * 100) / 100,
        type: e.args?.data?.type || e.args?.type || null,
        functionName: e.args?.data?.functionName || null,
      });
    }
  }

  // 汇总绘制区域（只统计有界四边形的包围盒面积，反映单次裁剪范围）
  const regionAgg = { drawer: { clips: 0, areaSum: 0, maxArea: 0, paintMs: 0 }, stage: { clips: 0, areaSum: 0, maxArea: 0, paintMs: 0 }, chrome: { clips: 0, areaSum: 0, maxArea: 0, paintMs: 0 } };
  for (const p of paints) {
    const r = regionAgg[p.region];
    r.clips += 1;
    r.paintMs += p.durMs;
    if (p.parsed && !p.parsed.unbounded) {
      const area = Math.max(0, p.parsed.rect.w * p.parsed.rect.h);
      r.areaSum += area;
      if (area > r.maxArea) r.maxArea = area;
    }
  }
  const paintByNodeList = [...paintByNode.values()]
    .map((p) => ({ ...p, totalMs: Math.round(p.totalMs * 100) / 100, maxMs: Math.round(p.maxMs * 100) / 100 }))
    .sort((a, b) => b.totalMs - a.totalMs);
  const largestClips = paints
    .filter((p) => p.parsed && !p.parsed.unbounded)
    .sort((a, b) => b.parsed.rect.w * b.parsed.rect.h - a.parsed.rect.w * a.parsed.rect.h)
    .slice(0, 15)
    .map((p) => ({ nodeName: p.nodeName, region: p.region, durMs: p.durMs, rect: p.parsed.rect }));
  const topSlices = longSlices.sort((a, b) => b.durMs - a.durMs).slice(0, 25);

  const round = (v) => Math.round(v * 100) / 100;
  const traceAgg = {};
  for (const [name, a] of Object.entries(agg)) {
    if (a.count === 0) continue;
    traceAgg[name] = {
      count: a.count,
      totalMs: round(a.totalMs),
      maxMs: round(a.maxMs),
      avgMs: round(a.totalMs / a.count),
    };
  }

  return {
    eventCount: events.length,
    traceAgg,
    layout: {
      eventsWithData: layoutEventsWithData,
      dirtyObjectsSum: layoutDirtySum,
      totalObjectsSum: layoutObjectsSum,
      elementRecalcSum: styleElementSum,
    },
    paintRegions: regionAgg,
    paintClipCount: paints.length,
    paintByNode: paintByNodeList,
    largestPaintClips: largestClips,
    topLongSlices: topSlices,
  };
}

// 把页面内长帧与同钟的工作环对齐归因
export function attributeLongFrames(frameSummary, monitorFrames, rings) {
  const frameWork = rings.frameWork || [];
  const scrollRuns = rings.scrollRuns || [];
  return frameSummary.longFrameList.map((lf) => {
    const t0 = lf.t;
    const t1 = lf.t + lf.dt;
    const work = frameWork.filter((r) => r.t >= t0 - 8 && r.t <= t1 + 8);
    const scroll = scrollRuns.filter((r) => r.t >= t0 - 8 && r.t <= t1 + 8);
    const renderMs = work.reduce((a, r) => a + r.ms, 0);
    const scrollMs = scroll.reduce((a, r) => a + r.ms, 0);
    return {
      frameT: lf.t,
      dtMs: lf.dt,
      renderWorkCalls: work.length,
      renderWorkMs: Math.round(renderMs * 100) / 100,
      renderMaxMs: Math.round((work.reduce((m, r) => Math.max(m, r.ms), 0)) * 100) / 100,
      scrollHandlerCalls: scroll.length,
      scrollHandlerMs: Math.round(scrollMs * 100) / 100,
      scrollMaxMs: Math.round((scroll.reduce((m, r) => Math.max(m, r.ms), 0)) * 100) / 100,
      sectionCount: scroll[0]?.sections ?? null,
      explanation:
        scrollMs > renderMs + 1
          ? '抽屉滚动联动（读写/布局）主导'
          : renderMs > scrollMs + 1
            ? '颜色条整幅重绘主导'
            : '两者叠加 / 主线程其他任务',
    };
  });
}
