/**
 * 轻量性能打点：浏览器测量脚本会读取 window.__LAB_PERF__ 作为
 * CDP ScriptDuration 之外的应用层旁证（模块体执行 → 首屏渲染、手册加载 → 渲染）。
 */
export function perfMark(name: string): void {
  try {
    performance.mark(name);
  } catch {
    /* 某些受限环境无 Performance 接口时忽略 */
  }
}

export function perfMeasure(name: string, startMark: string, endMark?: string): number | null {
  try {
    if (endMark) performance.mark(`${name}:end`);
    performance.measure(name, startMark, endMark ? `${name}:end` : undefined);
    const entries = performance.getEntriesByName(name, 'measure');
    const last = entries[entries.length - 1];
    return last ? last.duration : null;
  } catch {
    return null;
  }
}

export interface LabPerfSnapshot {
  measures: Record<string, number>;
  marks: Record<string, number>;
  now: number;
}

export function collectPerf(): LabPerfSnapshot {
  const measures: Record<string, number> = {};
  const marks: Record<string, number> = {};
  for (const e of performance.getEntriesByType('measure')) {
    measures[e.name] = Math.round(e.duration * 100) / 100;
  }
  for (const e of performance.getEntriesByType('mark')) {
    marks[e.name] = Math.round(e.startTime * 100) / 100;
  }
  return { measures, marks, now: Math.round(performance.now() * 100) / 100 };
}
