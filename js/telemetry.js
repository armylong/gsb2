// telemetry.js —— 资源时序、帧等待、事件流的统一记录；测试脚本与调试面板都读这里
const events = [];
const listeners = new Set();

export function logEvent(type, detail = {}) {
  const entry = { t: performance.now(), type, detail };
  events.push(entry);
  listeners.forEach((fn) => {
    try { fn(entry); } catch { /* 监听器异常不影响主流程 */ }
  });
  return entry;
}

export function getEvents() {
  return events.slice();
}

export function clearEvents() {
  events.length = 0;
  listeners.forEach((fn) => {
    try { fn(null); } catch { /* ignore */ }
  });
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// 读取当前所有资源计时；transferSize=0（跨域或缓存命中）时退回 decodedBodySize
export function getResources() {
  return performance.getEntriesByType('resource').map((r) => ({
    name: r.name,
    short: r.name.replace(location.origin, '.'),
    initiatorType: r.initiatorType,
    transferSize: r.transferSize || r.decodedBodySize || 0,
    duration: Math.round(r.duration * 10) / 10,
    startTime: Math.round(r.startTime * 10) / 10,
  }));
}

export function bytesOf(predicate) {
  return getResources()
    .filter((r) => predicate(r.short))
    .reduce((sum, r) => sum + r.transferSize, 0);
}

// 帧采样器：动画运行期间统计 rAF 间隔与每帧实际工作耗时
// deltaMs 反映“帧等待”（vsync 节拍 + 掉帧）；workMs 反映主线程在这一帧干了多久（CPU 降速会明显变大）
export function createFrameSampler(label) {
  const samples = [];
  const work = [];
  let rafId = null;
  let last = 0;
  let running = false;

  function tick(now) {
    if (!running) return;
    if (last) samples.push(now - last);
    last = now;
    rafId = requestAnimationFrame(tick);
  }

  return {
    label,
    start() {
      if (running) return;
      running = true;
      last = 0;
      samples.length = 0;
      work.length = 0;
      rafId = requestAnimationFrame(tick);
      logEvent('frame-sampler:start', { label });
    },
    stop() {
      if (!running) return;
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      logEvent('frame-sampler:stop', { label, ...this.stats() });
    },
    // 由动画引擎在每帧绘制前后调用，记录该帧主线程计算/绘制耗时
    recordWork(ms) {
      if (running) work.push(ms);
    },
    stats() {
      const avg = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
      const round = (n) => Math.round(n * 10) / 10;
      return {
        frames: samples.length,
        avgDeltaMs: round(avg(samples)),
        longFrames: samples.filter((d) => d > 32).length,
        maxDeltaMs: round(samples.length ? Math.max(...samples) : 0),
        avgWorkMs: round(avg(work)),
        maxWorkMs: round(work.length ? Math.max(...work) : 0),
      };
    },
  };
}
