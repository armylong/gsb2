// 浏览器资源记录：PerformanceResourceTiming 的现场快照，外加长任务统计。
// 用于在页面上直接看到本次访问实际拉了哪些脚本/数据、各花了多少传输时间。
export interface ResourceRow {
  name: string;
  initiator: string;
  durationMs: number;
  transferSize: number;
  encodedSize: number;
  decodedSize: number;
  protocol: string;
}

export interface PerfSnapshot {
  resources: ResourceRow[];
  totalTransfer: number;
  totalDecoded: number;
  longTasks: number;
  longTaskMaxMs: number;
  navTiming: {
    domContentLoaded: number;
    loadEvent: number;
    responseEnd: number;
    transferSize: number;
  } | null;
  paint?: { fcp?: number };
}

const longTaskDurations: number[] = [];
let observing = false;

/** 长任务观察器：复盘加载若抢占主线程，这里会留下证据。 */
export function startLongTaskObserver(): void {
  if (observing || typeof PerformanceObserver === 'undefined') return;
  observing = true;
  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTaskDurations.push(entry.duration);
    });
    po.observe({ entryTypes: ['longtask'] });
  } catch {
    /* 部分浏览器不支持 longtask，静默降级 */
  }
}

export function collectPerf(): PerfSnapshot {
  const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
  const resources: ResourceRow[] = entries.map((e) => ({
    name: e.name,
    initiator: e.initiatorType,
    durationMs: Math.round(e.duration * 10) / 10,
    transferSize: e.transferSize,
    encodedSize: e.encodedBodySize,
    decodedSize: e.decodedBodySize,
    protocol: e.nextHopProtocol,
  }));
  const totalTransfer = resources.reduce((s, r) => s + r.transferSize, 0);
  const totalDecoded = resources.reduce((s, r) => s + r.decodedSize, 0);

  const nav = performance.getEntriesByType('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;

  let fcp: number | undefined;
  try {
    const paint = performance.getEntriesByName('first-contentful-paint')[0];
    if (paint) fcp = Math.round(paint.startTime);
  } catch {
    /* 忽略 */
  }

  return {
    resources,
    totalTransfer,
    totalDecoded,
    longTasks: longTaskDurations.length,
    longTaskMaxMs: longTaskDurations.length ? Math.round(Math.max(...longTaskDurations)) : 0,
    navTiming: nav
      ? {
          domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
          loadEvent: Math.round(nav.loadEventEnd),
          responseEnd: Math.round(nav.responseEnd),
          transferSize: nav.transferSize,
        }
      : null,
    paint: fcp !== undefined ? { fcp } : undefined,
  };
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
