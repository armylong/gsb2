/**
 * 全局事件时间线。
 *
 * 回答「什么时间能听到、什么时间才该去算图」：
 *  - download  音频/资源的网络下载（PerformanceResourceTiming，含 transferSize）
 *  - decode    主线程 OfflineAudioContext.decodeAudioData（波形计算专用，跑在浏览器
 *              原生音频线程；普通试听的媒体解码走 <audio> 管线，不产生这里的事件）
 *  - media     试听播放管线事件（select / loadstart / loadedmetadata / canplay / play / pause / seek）
 *  - worker    波形任务的生命周期（request / fetch-start / decode-start / ready / aborted / terminated）
 *  - ui        主线程卡顿（longtask）、面板开关等界面事件
 *
 * 所有时间戳用 performance.now()（相对页面导航的毫秒），可直接算差值。
 */

const events = [];
const listeners = new Set();

export function mark(kind, label, detail = {}) {
  const entry = {
    t: Math.round(performance.now() * 10) / 10,
    kind,
    label,
    detail,
  };
  events.push(entry);
  for (const fn of listeners) {
    try { fn(entry); } catch { /* 监听器异常不影响主流程 */ }
  }
  // 同步打到 console，真实浏览器 DevTools 里也能按时间排序查看
  const tag = `[${Math.round(entry.t)}ms][${kind}]`;
  if (kind === 'decode' || kind === 'ui') console.warn(tag, label, detail);
  else console.info(tag, label, detail);
  return entry;
}

export function getEvents() {
  return events.slice();
}

export function clearEvents() {
  events.length = 0;
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 监听资源下载。音频文件会以 media 类型出现在 initiatorType 中，
 * 但为了区分「试听元数据请求」和「波形分析拉取」，调用方会再打语义标签，
 * 这里负责把原始 ResourceTiming 落库。
 */
export function observeResources() {
  try {
    const po = new PerformanceObserver((list) => {
      for (const r of list.getEntries()) {
        if (!r.name.endsWith('.m4a')) continue;
        mark('download', r.name.split('/').pop(), {
          initiatorType: r.initiatorType,
          durationMs: Math.round(r.duration * 10) / 10,
          encodedSize: r.encodedBodySize,
          transferSize: r.transferSize,
          startMs: Math.round(r.startTime * 10) / 10,
        });
      }
    });
    po.observe({ type: 'resource', buffered: true });
  } catch (err) {
    console.warn('PerformanceObserver 不可用:', err);
  }
}

/**
 * 监听主线程长任务（>50ms）。波形计算放在 Worker 中，正常情况下这里
 * 只应有极短的绘制任务；一旦 Worker 回传大数组或 Canvas 绘制挤占主线程，
 * 会在这里显形 —— 这正是区分「首段播得慢」与「算图挤占界面」的依据。
 */
export function observeLongTasks() {
  try {
    const po = new PerformanceObserver((list) => {
      for (const task of list.getEntries()) {
        mark('ui', '主线程长任务', {
          durationMs: Math.round(task.duration * 10) / 10,
          startMs: Math.round(task.startTime * 10) / 10,
        });
      }
    });
    po.observe({ type: 'longtask', buffered: true });
  } catch {
    // 部分浏览器不支持 longtask，测试里改用 requestAnimationFrame 帧间隔兜底
  }
}

/** 帧间隔兜底统计：记录超过 50ms 的掉帧区间 */
export function observeFrameJank() {
  let last = performance.now();
  function tick(now) {
    const gap = now - last;
    last = now;
    if (gap > 50) {
      mark('ui', '帧间隔超 50ms（可能掉帧）', { gapMs: Math.round(gap * 10) / 10 });
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/** 汇总统计，供页面底部摘要与测试脚本读取 */
export function summarize() {
  const byKind = {};
  for (const e of events) {
    byKind[e.kind] = (byKind[e.kind] || 0) + 1;
  }
  const downloads = events.filter((e) => e.kind === 'download');
  const decodes = events.filter((e) => e.kind === 'decode');
  const longTasks = events.filter((e) => e.kind === 'ui' && e.label.includes('长任务'));
  const janks = events.filter((e) => e.kind === 'ui' && e.label.includes('帧间隔'));
  return {
    counts: byKind,
    audioDownloadBytes: downloads.reduce((s, e) => s + (e.detail.transferSize || 0), 0),
    decodeCount: decodes.length,
    decodeTotalMs: Math.round(decodes.reduce((s, e) => s + (e.detail.durationMs || 0), 0) * 10) / 10,
    longTaskCount: longTasks.length,
    longTaskTotalMs: Math.round(longTasks.reduce((s, e) => s + (e.detail.durationMs || 0), 0) * 10) / 10,
    jankCount: janks.length,
  };
}
