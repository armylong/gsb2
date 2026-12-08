/**
 * 霜桥气象站 · 正规通道 Service Worker
 * 作用域: /station/（本文件位于 /station/sw.js）
 *
 * 策略:
 *  - /station/releases/vX/**  版本化不可变包 -> cache-first。
 *    URL 里带版本号，v1/v2 各自独立缓存；命中的永远是「本页所属版本」的包，
 *    发布新版本不会让旧标签读到错版本，也不会因为旧包被清理而 404。
 *  - /station/ 外壳 HTML      -> network-first，离线时回退最近一次缓存的外壳。
 *  - 其它请求（/api/** 等）    -> 直接走网络，不拦截语义。
 *
 * 注意：这里刻意不做「统一缓存同一个 wind-terms.json」之类的跨版本共享键，
 * 版本隔离正是本实验室要演示的修复要点。
 */
const CACHE = 'frostbridge-station-assets-1';
const VERSIONED_RE = /^https?:\/\/[^/]+\/station\/releases\/v[12]\//;
const SHELL_KEY = '/station/__shell__';

self.addEventListener('install', (event) => {
  // 立即激活，配合 clients.claim() 让首次打开的页面也尽快受控
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('frostbridge-station-') && k !== CACHE)
        .map((k) => caches.delete(k)),
    );
    await self.clients.claim();
  })());
});

async function cachePut(request, response) {
  try {
    const cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
  } catch {
    /* 缓存写入失败不影响响应 */
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1) 版本化不可变包：cache-first，未命中走网络并回填
  if (VERSIONED_RE.test(req.url)) {
    event.respondWith((async () => {
      const cached = await caches.match(req, { ignoreVary: true });
      if (cached) {
        // 命中缓存：不产生服务器请求（DevTools 中 Size = ServiceWorker）
        return cached;
      }
      try {
        const res = await fetch(req);
        if (res && res.ok) await cachePut(req, res);
        return res;
      } catch (err) {
        // 网络失败（断线）时再找一次缓存（例如 Vary/键差异）
        const fallback = await caches.match(req, { ignoreVary: true });
        if (fallback) return fallback;
        throw err;
      }
    })());
    return;
  }

  // 2) 站外壳 /station/：network-first，离线回退缓存外壳
  if (url.pathname === '/station/' || url.pathname === '/station') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(SHELL_KEY, res.clone());
        }
        return res;
      } catch {
        const cachedShell = await caches.match(SHELL_KEY);
        if (cachedShell) return cachedShell;
        throw new Error('离线且无缓存外壳');
      }
    })());
    return;
  }

  // 3) 其余（/api/release 轮询、控制台、报告等）默认直连
});
