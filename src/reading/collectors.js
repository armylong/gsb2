/**
 * 被动采集器（阅读包加载时立即安装）
 *
 * 只依赖 PerformanceObserver + buffered 条目，不做任何轮询、不读 DOM 结构、
 * 不在键入路径上做重活，因此对正常阅读的影响只是浏览器本身已有的指标开销。
 */
import { recordEntry } from './visit-store.js';

const POINTER_EVENTS = new Set([
  'pointerdown',
  'pointerup',
  'click',
  'keydown',
  'keyup',
  'input',
]);

const RESOURCE_TYPES = new Set(['img', 'script', 'css', 'link', 'fetch', 'xmlhttprequest']);

function observe(type, options, handle) {
  if (typeof PerformanceObserver === 'undefined') return null;
  if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return null;
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) handle(entry);
    });
    observer.observe({ type, buffered: true, ...options });
    return observer;
  } catch {
    return null;
  }
}

export function installCollectors() {
  const observers = [];

  observers.push(
    observe('largest-contentful-paint', {}, (entry) => recordEntry(entry)),
  );

  observers.push(
    observe('layout-shift', {}, (entry) => recordEntry(entry)),
  );

  observers.push(
    observe('event', { durationThreshold: 16 }, (entry) => {
      if (POINTER_EVENTS.has(entry.name)) recordEntry(entry);
    }),
  );

  observers.push(
    observe('resource', {}, (entry) => {
      /* 只归档与阅读相关的资源；fetch/XHR 用于“迟报到”归因验证 */
      if (RESOURCE_TYPES.has(entry.initiatorType)) recordEntry(entry);
    }),
  );

  observers.push(
    observe('longtask', {}, (entry) => recordEntry(entry)),
  );

  return () => {
    for (const observer of observers) {
      try {
        observer?.disconnect();
      } catch {
        /* ignore */
      }
    }
  };
}
