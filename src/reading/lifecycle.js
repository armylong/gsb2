/**
 * 访问生命周期（阅读包加载时立即安装）
 *
 * - 首次加载 / 刷新 / 前进后退：按 Navigation Timing 类型开一个文档级访问
 * - 软切页（pushState / hash / replaceState 的站内切换）：结束当前访问并开新编号
 * - BFCache 恢复：开新访问，并明确标出“没有重新加载”
 * - pagehide：收尾当前访问并立刻落盘；visibilitychange(hidden) 只落盘，不结束访问
 */
import {
  beginVisit,
  createVisit,
  endCurrentVisit,
  flushNow,
  getCurrentVisit,
  recordNavigation,
  syncArchive,
  DOC_TIME_ORIGIN,
} from './visit-store.js';

function navigationType() {
  const nav = performance.getEntriesByType('navigation')[0];
  if (nav?.type) return nav.type; // navigate | reload | back_forward
  const legacy = performance.navigation?.type;
  if (legacy === 1) return 'reload';
  if (legacy === 2) return 'back_forward';
  return 'navigate';
}

function kindForNavigation(type) {
  if (type === 'reload') return 'reload';
  if (type === 'back_forward') return 'back_forward';
  return 'initial';
}

function readNavigation() {
  const nav = performance.getEntriesByType('navigation')[0] || null;
  if (!nav) return null;
  return {
    type: nav.type,
    startTime: nav.startTime,
    responseStart: nav.responseStart,
    responseEnd: nav.responseEnd,
    domInteractive: nav.domInteractive,
    domContentLoadedEventEnd: nav.domContentLoadedEventEnd,
    loadEventEnd: nav.loadEventEnd,
    transferSize: nav.transferSize,
    encodedBodySize: nav.encodedBodySize,
    decodedBodySize: nav.decodedBodySize,
    nextHopProtocol: nav.nextHopProtocol,
    redirectCount: nav.redirectCount,
  };
}

function closeForDocumentEnd(reason) {
  endCurrentVisit(reason);
  flushNow();
}

let installed = false;

export function installLifecycle() {
  if (installed) return getCurrentVisit();
  installed = true;

  const kind = kindForNavigation(navigationType());
  /* 文档级访问的条目窗口从文档开始算起：buffered 的资源/LCP 条目时间早于
     脚本执行时间，但都属于这次文档加载 */
  const visit = createVisit(kind, {
    title: document.title,
    entryWindowStart: DOC_TIME_ORIGIN,
  });
  recordNavigation(readNavigation());

  const fillNavigation = () => recordNavigation(readNavigation());
  if (document.readyState === 'complete') {
    fillNavigation();
  } else {
    window.addEventListener('load', fillNavigation, { once: true });
  }

  window.addEventListener('pagehide', (event) => {
    closeForDocumentEnd(event.persisted ? 'pagehide:bfcache' : 'pagehide');
  });

  /* 后台/移动端可能没有 pagehide：只落盘，不在这里结束访问，
     否则回到前台后的条目会落在已结束的访问之外 */
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushNow();
  });

  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    /* BFCache 恢复：本内存里没有离开期间其他文档写入的访问，先同步归档 */
    syncArchive();
    /* 文档没有重新加载，没有新的导航计时 */
    createVisit('bfcache', {
      title: document.title,
      entryWindowStart: performance.timeOrigin + performance.now(),
    });
  });

  /* 同文档内的位置变化（popstate 与 hashchange 可能同时来）：
     只要 URL 与当前访问记录的不同，就结束当前访问并开新编号。
     用微任务去重，避免一次后退产生两个访问。 */
  let locationChangeQueued = false;
  const onSameDocumentLocationChange = (kind) => {
    if (locationChangeQueued) return;
    locationChangeQueued = true;
    queueMicrotask(() => {
      locationChangeQueued = false;
      const current = getCurrentVisit();
      if (!current) return;
      if (current.url === location.href) return;
      beginVisit(kind, {
        endReason: kind,
        title: document.title,
        path: location.pathname,
        search: location.search,
        entryWindowStart: performance.timeOrigin + performance.now(),
      });
    });
  };

  window.addEventListener('popstate', () => onSameDocumentLocationChange('soft:popstate'));
  window.addEventListener('hashchange', () => onSameDocumentLocationChange('soft:hashchange'));

  return visit;
}
