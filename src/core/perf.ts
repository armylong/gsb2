// 轻量性能探针：只做观测，不参与业务。
// - performance marks 记录冷开关键时刻（摘要首次可操作 = summary-interactive）
// - PerformanceObserver 采集 longtask（>50ms），供开关多轮后比较后台开销
// - 维护 Worker / RAF / 代次失效计数器，供实测脚本核对资源是否真正回收

export interface LongTaskRecord {
  start: number; // 相对 timeOrigin 的毫秒
  duration: number;
}

export interface GraphResourceRecord {
  url: string;
  kind: 'graph-chunk' | 'worker' | 'relations-data' | 'graph-css' | 'other';
  bytes: number; // ResourceTiming encodedBodySize（跨源/缓存时可能为 0，脚本另用 CDP 核对）
  durationMs: number;
}

class PerfProbe {
  readonly marks: Record<string, number> = {};
  readonly longTasks: LongTaskRecord[] = [];
  readonly graphResources: GraphResourceRecord[] = [];
  counters = {
    workersCreated: 0,
    workersTerminated: 0,
    rafScheduled: 0,
    rafExecuted: 0,
    staleFilterRuns: 0,
    staleGraphReplies: 0,
    graphBuilds: 0,
    graphOpens: 0,
    graphCloses: 0,
  };
  private longTaskObserver: PerformanceObserver | null = null;
  private graphPhase = false;

  constructor() {
    try {
      if (typeof PerformanceObserver !== 'undefined') {
        this.longTaskObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            this.longTasks.push({ start: entry.startTime, duration: entry.duration });
          }
        });
        this.longTaskObserver.observe({ entryTypes: ['longtask'] });
      }
    } catch {
      // 某些环境不支持 longtask，实测脚本改用 CDP TaskDuration
    }
  }

  mark(name: string): number {
    const now = performance.now();
    this.marks[name] = now;
    try {
      performance.mark(name);
    } catch {
      /* ignore */
    }
    return now;
  }

  /** 图形阶段开始：之后扫描到的资源条目归入图形资源 */
  beginGraphPhase(): void {
    this.graphPhase = true;
  }

  endGraphPhase(): void {
    this.graphPhase = false;
  }

  isGraphPhase(): boolean {
    return this.graphPhase;
  }

  addGraphResource(url: string, kind: GraphResourceRecord['kind'], bytes: number, durationMs: number): void {
    if (!this.graphResources.some((r) => r.url === url)) {
      this.graphResources.push({ url, kind, bytes, durationMs });
    }
  }

  /** 从 ResourceTiming 补采图形相关资源（动态 chunk / worker / json / css） */
  collectGraphResourcesFromTiming(): GraphResourceRecord[] {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
    for (const e of entries) {
      const u = e.name;
      if (!/graph|relations/i.test(u)) continue;
      let kind: GraphResourceRecord['kind'] = 'other';
      if (/graph-worker/i.test(u)) kind = 'worker';
      else if (/relations\.json/i.test(u)) kind = 'relations-data';
      else if (/graph-[^/]*\.css/i.test(u)) kind = 'graph-css';
      else if (/graph/i.test(u) && /\.js(\?|$)/i.test(u)) kind = 'graph-chunk';
      this.addGraphResource(u, kind, e.encodedBodySize || e.transferSize || 0, e.duration);
    }
    return this.graphResources;
  }

  /** 取出并清空 longtask（用于分阶段空闲开销采样） */
  drainLongTasks(): LongTaskRecord[] {
    const out = this.longTasks.splice(0, this.longTasks.length);
    return out;
  }

  snapshot() {
    return {
      marks: { ...this.marks },
      longTaskCount: this.longTasks.length,
      longTasks: [...this.longTasks],
      graphResources: this.collectGraphResourcesFromTiming(),
      counters: { ...this.counters },
      now: performance.now(),
    };
  }
}

export const perf = new PerfProbe();
