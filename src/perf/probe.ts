// 真实浏览器性能探针：长任务、Event Timing、按键派发延迟、帧间隔与自定义标记。
// 由入口静态安装（体积极小），基准脚本通过 window.__WAX_PERF__ 读取两版对照数据。
import type { KeyProbeRecord, WaxPerfProbe } from '../types';

const FRAME_RING = 2400;

export function installPerfProbe(): WaxPerfProbe {
  const probe: WaxPerfProbe = {
    installedAt: performance.now(),
    longtasks: [],
    events: [],
    keys: [],
    marks: [],
    frameIntervals: [],
  };
  window.__WAX_PERF__ = probe;

  // 1) Long Tasks（主线程阻塞的直接证据）
  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        probe.longtasks.push({
          startTime: entry.startTime,
          duration: entry.duration,
          name: entry.name,
        });
      }
    });
    po.observe({ entryTypes: ['longtask'] });
  } catch {
    /* 浏览器不支持时忽略 */
  }

  // 2) Event Timing（keydown / input / click 的处理时长）
  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const e = entry as PerformanceEntry & {
          processingStart?: number;
          processingEnd?: number;
        };
        probe.events.push({
          name: entry.name,
          startTime: entry.startTime,
          duration: entry.duration,
          processingStart: e.processingStart,
          processingEnd: e.processingEnd,
        });
      }
    });
    // TS 5.9 的 DOM 类型尚未声明 durationThreshold，运行时 Chromium 支持。
    const eventOptions = {
      type: 'event',
      buffered: true,
      durationThreshold: 16,
    } as PerformanceObserverInit;
    po.observe(eventOptions);
  } catch {
    /* ignore */
  }

  // 3) 按键响应探针：捕获阶段记录事件创建→派发延迟，rAF 记录下一帧
  document.addEventListener(
    'keydown',
    (event) => {
      const at = performance.now();
      const record: KeyProbeRecord = {
        key: event.key,
        code: event.code,
        at,
        eventTs: event.timeStamp,
        dispatchLag: at - event.timeStamp,
      };
      probe.keys.push(record);
      if (probe.keys.length > 500) probe.keys.shift();
      requestAnimationFrame(() => {
        record.rafAt = performance.now();
      });
    },
    true,
  );

  // 4) 输入事件（文件名等）同样记录
  document.addEventListener(
    'input',
    (event) => {
      const target = event.target as HTMLElement | null;
      probe.marks.push({
        name: `input:${target?.id || target?.tagName || 'unknown'}`,
        t: performance.now(),
      });
      if (probe.marks.length > 1000) probe.marks.shift();
    },
    true,
  );

  // 5) 帧间隔环形缓冲（生成期间掉帧/卡顿的旁证）
  let last = performance.now();
  const frameTick = (now: number) => {
    probe.frameIntervals.push(Math.round((now - last) * 100) / 100);
    if (probe.frameIntervals.length > FRAME_RING) {
      probe.frameIntervals.splice(0, probe.frameIntervals.length - FRAME_RING);
    }
    last = now;
    requestAnimationFrame(frameTick);
  };
  requestAnimationFrame(frameTick);

  return probe;
}

export function perfMark(name: string): void {
  const probe = window.__WAX_PERF__;
  if (probe) {
    probe.marks.push({ name, t: performance.now() });
    if (probe.marks.length > 1000) probe.marks.shift();
  }
}
