// preload.js —— 两种可测的预载策略 + 按需基线
// eager：说明页挂载后立即预载两个动画，首交互零等待，但冷开即付出全部字节
// idle：等浏览器空闲（requestIdleCallback，2s 兜底）再预载，日常浏览期间不抢主线程
// on-demand：完全不预载，点击时才拉取，作为对照基线
import { preloadScope } from './loader.js';
import { getSnapshot, subscribe } from './settings.js';
import { logEvent, bytesOf } from './telemetry.js';
import { scopeOf } from './manifest.js';

const DEMO_IDS = ['demo/flat', 'demo/corrugated'];
let idleHandle = null;
let runToken = 0;

function cancelScheduled() {
  if (idleHandle != null) {
    if (idleHandle.cancel) idleHandle.cancel();
    else clearTimeout(idleHandle);
    idleHandle = null;
  }
}

function idleCallback(cb, timeout = 2000) {
  if ('requestIdleCallback' in window) {
    return window.requestIdleCallback(cb, { timeout });
  }
  return setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 50 }), timeout);
}

async function runPreload(reason) {
  const token = ++runToken;
  const before = bytesOf(() => true);
  logEvent('preload:run', { reason, token, bytesBefore: before });
  for (const id of DEMO_IDS) {
    if (token !== runToken) {
      logEvent('preload:cancelled', { reason, token });
      return;
    }
    await preloadScope(id, reason);
  }
  if (token === runToken) {
    const after = bytesOf(() => true);
    logEvent('preload:complete', { reason, token, extraBytes: after - before, bytesAfter: after });
    document.dispatchEvent(new CustomEvent('preload:complete', {
      detail: { reason, extraBytes: after - before },
    }));
  }
}

export function applyStrategy() {
  cancelScheduled();
  const { strategy } = getSnapshot();
  logEvent('preload:strategy', { strategy });

  if (strategy === 'eager') {
    runPreload('eager'); // 立刻开始，不等空闲
  } else if (strategy === 'idle') {
    // 页面 load 后再排一个 idle 回调；load 已过则直接排
    const schedule = () => { idleHandle = idleCallback(() => runPreload('idle')); };
    if (document.readyState === 'complete') schedule();
    else window.addEventListener('load', schedule, { once: true });
  }
  // on-demand：什么都不做
}

export function initPreload() {
  applyStrategy();
  subscribe(() => applyStrategy());
}

// 供调试面板/测试查询：每个 demo 的资源范围里，哪些 URL 已经完成下载
export function preloadStatus() {
  const loaded = new Set(
    performance.getEntriesByType('resource').map((r) => new URL(r.name).href)
  );
  return DEMO_IDS.map((id) => {
    const urls = scopeOf(id).map((s) => new URL(s, location.href).href);
    const done = urls.filter((u) => loaded.has(u));
    return { id, total: urls.length, loaded: done.length, complete: done.length === urls.length };
  });
}
