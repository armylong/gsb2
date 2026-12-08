// loader.js —— 带竞向保护的分包加载器
// 每次导航领取一个递增 token；过期 token 的结果一律不得接管界面（由调用方在 commit 前检查）。
import { logEvent } from './telemetry.js';
import { scopeOf } from './manifest.js';

const moduleCache = new Map();   // url -> Promise(namespace)
const assetCache = new Map();    // url -> Promise(blob URL)
let navSeq = 0;

export function newNavToken() {
  navSeq += 1;
  return navSeq;
}

export function isStale(token) {
  return token !== navSeq;
}

function absUrl(spec) {
  return new URL(spec, location.href).href;
}

// 动态 import 自带模块去重；这里再缓存 Promise，preload 与实际导航共享同一份
export function loadModule(spec) {
  const url = absUrl(spec);
  if (!moduleCache.has(url)) {
    moduleCache.set(url, import(url));
  }
  return moduleCache.get(url);
}

// 材料图通过 fetch 取为 blob，配合 AbortSignal：导航作废时可立即中止未完成的下载
export function loadAsset(spec, signal) {
  const url = absUrl(spec);
  if (assetCache.has(url)) return assetCache.get(url);
  const p = fetch(url, { signal })
    .then((res) => {
      if (!res.ok) throw new Error(`材料图加载失败 ${spec}: HTTP ${res.status}`);
      return res.blob();
    })
    .then((blob) => URL.createObjectURL(blob))
    .catch((err) => {
      assetCache.delete(url); // 中止/失败后允许重试
      throw err;
    });
  assetCache.set(url, p);
  return p;
}

// 加载某个路由的完整范围（chunk + 材料图）。token 仅用于日志，commit 检查在 router 做。
export async function loadRouteScope(routeId, token, signal) {
  const scope = scopeOf(routeId);
  logEvent('scope:load:start', { routeId, token, scope });
  const startedAt = performance.now();
  try {
    const modules = scope.filter((s) => s.endsWith('.js'));
    const assets = scope.filter((s) => !s.endsWith('.js'));
    const moduleNs = await Promise.all(modules.map((m) => loadModule(m)));
    const blobUrls = await Promise.all(assets.map((a) => loadAsset(a, signal)));
    const result = {
      routeId,
      token,
      modules: moduleNs,
      assets: Object.fromEntries(assets.map((a, i) => [a, blobUrls[i]])),
      waitedMs: performance.now() - startedAt,
    };
    logEvent('scope:load:done', { routeId, token, stale: isStale(token), waitedMs: Math.round(result.waitedMs) });
    return result;
  } catch (err) {
    logEvent('scope:load:error', { routeId, token, error: String(err), aborted: err.name === 'AbortError' });
    throw err;
  }
}

// 预载：不与任何导航 token 绑定，不带 AbortSignal（空闲/即时策略主动准备，不应被切路由打断）
export async function preloadScope(routeId, reason) {
  const scope = scopeOf(routeId);
  logEvent('scope:preload:start', { routeId, reason, scope });
  const startedAt = performance.now();
  try {
    await Promise.all(scope.map((s) =>
      s.endsWith('.js') ? loadModule(s) : loadAsset(s)
    ));
    logEvent('scope:preload:done', {
      routeId, reason,
      waitedMs: Math.round(performance.now() - startedAt),
    });
  } catch (err) {
    logEvent('scope:preload:error', { routeId, reason, error: String(err) });
  }
}
