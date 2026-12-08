/**
 * 访问快照：显示、导出、自动核验都只通过 buildVisitSnapshot(visit) 读取一次访问。
 *
 * 每个指标带 status：
 *  - ok             本次访问内测到了
 *  - empty          采集器正常，但本次访问内没有发生这类事件（0 是有效值）
 *  - unsupported    当前浏览器不支持该采集能力
 *  - not-applicable 该类指标对本次访问不成立（软切页 / BFCache 没有重新加载）
 *  - not-found     归档里没有这个访问编号
 */
import { median, round } from '../shared/util.js';
import { entriesWithinVisit } from '../shared/attribution.js';

const SUPPORT_TYPES = {
  lcp: 'largest-contentful-paint',
  layoutShift: 'layout-shift',
  eventTiming: 'event',
  resource: 'resource',
  longTask: 'longtask',
};

let cachedSupport = null;

function probeSupport() {
  if (cachedSupport) return cachedSupport;
  const types =
    typeof PerformanceObserver !== 'undefined' &&
    Array.isArray(PerformanceObserver.supportedEntryTypes)
      ? PerformanceObserver.supportedEntryTypes
      : [];
  cachedSupport = Object.fromEntries(
    Object.entries(SUPPORT_TYPES).map(([key, type]) => [key, types.includes(type)]),
  );
  return cachedSupport;
}

/* 测试可以注入能力表；浏览器里用真实探测结果 */
function capabilities(override) {
  return override ? { ...probeSupport(), ...override } : probeSupport();
}

const DOCUMENT_KINDS = new Set(['initial', 'reload', 'back_forward']);

function metric(value, status = 'ok', reason = null, extra = {}) {
  return { status, reason, value, ...extra };
}

function within(visit, list, key = 'startTime') {
  return entriesWithinVisit(visit, list, key);
}

function rel(visit, absTime) {
  return round(absTime - visit.docTimeOrigin);
}

function buildArrival(visit, caps) {
  if (!DOCUMENT_KINDS.has(visit.kind)) {
    const reason =
      visit.kind === 'bfcache'
        ? 'BFCache 恢复：文档没有重新加载，浏览器不会产生新的导航计时'
        : '软切页：同一文档内切换，没有新的文档导航计时';
    return metric(null, 'not-applicable', reason, { navType: visit.nav?.type ?? null });
  }
  if (!visit.nav) {
    return metric(null, 'empty', '本次访问没有读到文档导航计时');
  }
  const nav = visit.nav;
  return metric(
    {
      navType: nav.type,
      responseStart: round(nav.responseStart),
      domInteractive: round(nav.domInteractive),
      domContentLoaded: round(nav.domContentLoadedEventEnd),
      loadEventEnd: round(nav.loadEventEnd),
      transferSize: nav.transferSize ?? null,
      encodedBodySize: nav.encodedBodySize ?? null,
      nextHopProtocol: nav.nextHopProtocol ?? null,
    },
    'ok',
    null,
    { navType: nav.type },
  );
}

function buildLcp(visit, caps) {
  if (!caps.lcp) return metric(null, 'unsupported', '浏览器不支持 LCP（largest-contentful-paint）');
  const entries = within(visit, visit.entries.lcp);
  if (!entries.length) {
    return metric(null, 'empty', '本次访问内没有观察到 LCP 候选');
  }
  const last = entries[entries.length - 1];
  return metric(
    {
      startTime: rel(visit, last.startTime),
      loadTime: round(last.loadTime),
      renderTime: round(last.renderTime),
      size: last.size,
      url: last.url,
      element: last.element,
      deferredFromOtherVisit: Boolean(last.deferredFromOtherVisit),
    },
    'ok',
    last.deferredFromOtherVisit
      ? '该 LCP 图片由更早的访问发起，按资源归属归入本次访问'
      : null,
    { count: entries.length },
  );
}

function buildCls(visit, caps) {
  if (!caps.layoutShift) return metric(null, 'unsupported', '浏览器不支持 layout-shift');
  const entries = within(visit, visit.entries.layoutShift);
  const sum = entries.reduce((acc, e) => acc + (e.value || 0), 0);
  const largest = entries.reduce(
    (max, e) => (e.value > (max?.value ?? -Infinity) ? e : max),
    null,
  );
  return metric(
    {
      cls: round(sum, 4),
      count: entries.length,
      largest: largest
        ? {
            startTime: rel(visit, largest.startTime),
            value: round(largest.value, 4),
            sources: largest.sources,
          }
        : null,
    },
    'ok',
    entries.length ? null : '本次访问内没有版面挪动（0 是有效值）',
  );
}

function buildTyping(visit, caps) {
  const probes = within(visit, visit.typingProbes, 'keydownAt').filter(
    (p) => typeof p.frameLatencyMs === 'number',
  );
  if (!probes.length) {
    return metric(null, 'empty', '本次访问没有键入，未产生帧探针');
  }
  const values = probes.map((p) => p.frameLatencyMs);
  const sorted = [...values].sort((a, b) => a - b);
  return metric(
    {
      count: probes.length,
      medianFrameMs: round(median(values)),
      p95FrameMs: round(sorted[Math.floor((sorted.length - 1) * 0.95)]),
      maxFrameMs: round(Math.max(...values)),
      probes: probes.slice(-12).map((p) => ({
        key: p.key,
        keydownAt: rel(visit, p.keydownAt),
        frameLatencyMs: round(p.frameLatencyMs),
      })),
    },
    'ok',
  );
}

function buildInput(visit, caps) {
  const all = within(visit, visit.entries.interactions);
  const events = all.filter((e) => !e.longTask && e.interactionId);
  const longTasks = all.filter((e) => e.longTask);
  if (!caps.eventTiming && !events.length) {
    return metric(null, 'unsupported', '浏览器不支持 Event Timing');
  }
  if (!events.length) {
    return metric(null, 'empty', '本次访问没有观察到可计时的交互事件');
  }
  const worst = events.reduce((a, b) => (b.duration > a.duration ? b : a));
  return metric(
    {
      count: events.length,
      worstMs: round(worst.duration),
      medianMs: round(median(events.map((e) => e.duration))),
      medianDelayMs: round(median(events.map((e) => e.delay).filter((d) => d != null))),
      worst: {
        name: worst.name,
        startTime: rel(visit, worst.startTime),
        duration: round(worst.duration),
        interactionId: worst.interactionId,
        keyboard: Boolean(worst.keyboard),
        longTaskAtSameTime: longTasks.some(
          (t) => Math.abs(t.startTime - worst.startTime) < 50,
        ),
      },
    },
    'ok',
  );
}

function buildLongTasks(visit, caps) {
  if (!caps.longTask) return metric(null, 'unsupported', '浏览器不支持 longtask');
  const tasks = within(visit, visit.entries.interactions).filter((e) => e.longTask);
  return metric({
    count: tasks.length,
    totalMs: round(tasks.reduce((s, t) => s + t.duration, 0)),
    maxMs: tasks.length ? round(Math.max(...tasks.map((t) => t.duration))) : 0,
  });
}

function buildResources(visit, caps) {
  if (!caps.resource) return metric(null, 'unsupported', '浏览器不支持 Resource Timing');
  const entries = within(visit, visit.entries.resources);
  const items = entries.map((r) => ({
    name: r.name.split('?')[0],
    initiatorType: r.initiatorType,
    startTime: rel(visit, r.startTime),
    duration: round(r.duration),
    transferSize: r.transferSize,
    encodedBodySize: r.encodedBodySize,
  }));
  return metric({
    count: entries.length,
    transferBytes: entries.reduce((s, r) => s + (r.transferSize || 0), 0),
    slowCount: entries.filter((r) => r.duration > 400).length,
    items,
  });
}

function missingOf(parts) {
  const missing = [];
  for (const [name, m] of Object.entries(parts)) {
    if (!m || m.status === 'ok' || m.status === 'empty') continue;
    missing.push({ metric: name, status: m.status, reason: m.reason });
  }
  return missing;
}

export function buildVisitSnapshot(visit, options = {}) {
  if (!visit) {
    return {
      visitId: null,
      status: 'not-found',
      reason: '归档中没有这个访问编号',
      missing: [
        { metric: 'visit', status: 'not-found', reason: '归档中没有这个访问编号' },
      ],
    };
  }
  const caps = capabilities(options.capabilities);
  const metrics = {
    arrival: buildArrival(visit, caps),
    lcp: buildLcp(visit, caps),
    cls: buildCls(visit, caps),
    typing: buildTyping(visit, caps),
    input: buildInput(visit, caps),
    longTasks: buildLongTasks(visit, caps),
    resources: buildResources(visit, caps),
  };
  return {
    visitId: visit.visitId,
    seq: visit.seq,
    sessionId: visit.sessionId,
    docId: visit.docId,
    docTimeOrigin: round(visit.docTimeOrigin, 3),
    kind: visit.kind,
    navType: visit.nav?.type ?? null,
    url: visit.url,
    path: visit.path,
    title: visit.title,
    startedAt: round(visit.startedAt),
    startedAtIso: new Date(visit.startedAt).toISOString(),
    endedAt: visit.endedAt != null ? round(visit.endedAt) : null,
    endedAtIso: visit.endedAt != null ? new Date(visit.endedAt).toISOString() : null,
    durationMs:
      visit.endedAt != null ? round(visit.endedAt - visit.startedAt) : null,
    endReason: visit.endedReason,
    inferredEnd: Boolean(visit.inferredEnd),
    status: 'ok',
    metrics,
    missing: missingOf(metrics),
  };
}

export function buildVisitSummary(visit, options = {}) {
  const snap = buildVisitSnapshot(visit, options);
  return {
    visitId: snap.visitId,
    seq: snap.seq,
    kind: snap.kind,
    navType: snap.navType,
    path: snap.path,
    url: snap.url,
    title: snap.title,
    startedAt: snap.startedAt,
    elapsedAtRequest: snap.elapsedAtRequest,
    startedAtIso: snap.startedAtIso,
    endedAt: snap.endedAt,
    durationMs: snap.durationMs,
    endReason: snap.endReason,
    inferredEnd: snap.inferredEnd,
    metrics: Object.fromEntries(
      Object.entries(snap.metrics || {}).map(([key, m]) => [
        key,
        m ? { status: m.status, reason: m.reason ?? null, value: m.value ?? null } : null,
      ]),
    ),
  };
}
