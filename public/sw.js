/* 说明站 Service Worker：预热队列、去重、优先级提升与统计。
 *
 * 设计要点：
 *  1. 预热任务只在本 SW 内发起，带 x-prewarm 头，服务器按“预热优先级”调度。
 *  2. 用户的导航/点击请求若命中同一 URL 的在途预热，调用服务器 /__promote
 *     就地提升该连接优先级，并等待同一次下载 —— 不为同一块内容下载第二次。
 *  3. 预热失败（503/网络错误）会记入 failed 状态；用户之后点击该入口时
 *     按普通用户请求重新下载，成功后清除失败记录并计入“恢复”。
 *  4. 目录（/、/app.css、/app.js、/sw.js、manifest）不经过 SW 缓存，由服务器
 *     以最高优先级调度；SW 预热只在页面显式触发时进行。
 *  5. 预热任务在启动前有 500 ms 安静窗口；用户点击/导航会取消尚未开始的
 *     预热，只保留与目标页同一册的在途传输，供目标页直接复用。
 *
 * 统计（可跨页面导航保留在 META_CACHE）：
 *   downloadedBytes   全部真实网络字节（含预热与用户请求）
 *   userBytes         用户请求的字节
 *   prewarmBytes      预热请求的字节
 *   cacheHitBytes     从 Cache 直接响应的字节（不占网络）
 *   wastedBytes       预热下载但页面从未真正请求过的字节
 *   duplicateNetwork  同一资源发起过 >1 次网络请求的次数（应保持 0）
 */
const DOCS_CACHE = 'docs-v2';
const META_CACHE = 'lab-meta-v2';
const META_KEY = '/__lab/meta';

// 450 KB 刚好容得下“安装 + 校准”两册（约 348 KB），第三册（约 237 KB）会被
// 预算挡下；这样字节预算本身就是一个能被真实触发的约束，而不只是摆设。
const LIMIT_DEFAULTS = { concurrency: 2, maxDocs: 3, budget: 450 * 1024 };

const emptyStats = () => ({
  downloadedBytes: 0,
  userBytes: 0,
  prewarmBytes: 0,
  cacheHitBytes: 0,
  cacheHits: 0,
  userRequests: 0,
  prewarmFetches: 0,
  prewarmFailures: 0,
  preempted: 0,
  recovered: 0,
  networkAttempts: {},
  okFetches: {},
  assetBytes: {},
  prewarmDownloaded: {},
  used: {},
  failed: {},
  assetState: {},
  startedAt: Date.now(),
});

let stats = emptyStats();
let metaLoaded = null;

const inflight = new Map(); // key -> { promise, mode, controller, done }
const queue = [];
let activePrewarm = 0;
let peakPrewarm = 0;
let queuePeak = 0;
let limits = { ...LIMIT_DEFAULTS };
const countedDocs = new Set();
const countedBytes = new Set(); // doc -> 已计入预算，避免 shell/full 重复扣
let acceptedBytes = 0;

const docOf = (key) => {
  const m = key.match(/^\/docs\/([^/]+)\//);
  return m ? m[1] : null;
};

const newEntry = (key, url, mode, fetchOpts = {}) => {
  const controller = new AbortController();
  const entry = { key, url, mode, controller, done: false };
  entry.promise = transmit(key, url, mode, controller.signal, fetchOpts).then((result) => {
    entry.done = true;
    inflight.delete(key);
    pump();
    broadcast();
    return result;
  });
  inflight.set(key, entry);
  return entry;
};

async function transmit(key, url, mode, signal, opts = {}) {
  stats.networkAttempts[key] = (stats.networkAttempts[key] || 0) + 1;
  if (mode === 'prewarm') stats.prewarmFetches += 1;
  else stats.userRequests += 1;

  const headers = mode === 'prewarm' ? { 'x-prewarm': '1' } : {};
  let res;
  try {
    res = await fetch(new Request(url, {
      headers,
      cache: 'no-store',
      signal,
      redirect: 'follow',
      credentials: 'same-origin',
    }));
  } catch (err) {
    return { ok: false, error: signal.aborted ? 'aborted' : String(err) };
  }

  if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, status: res.status };

  try {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    let lastTick = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
      stats.downloadedBytes += value.byteLength;
      if (mode === 'prewarm') {
        stats.prewarmBytes += value.byteLength;
        stats.prewarmDownloaded[key] = (stats.prewarmDownloaded[key] || 0) + value.byteLength;
      } else {
        stats.userBytes += value.byteLength;
      }
      const tick = Math.floor(total / 20480);
      if (String(tick) !== lastTick) { lastTick = String(tick); broadcast(); }
    }
    stats.assetBytes[key] = total;
    stats.okFetches[key] = (stats.okFetches[key] || 0) + 1;
    const blob = new Blob(chunks, { type: res.headers.get('content-type') || 'application/octet-stream' });
    const cache = await caches.open(DOCS_CACHE);
    await cache.put(new Request(key), new Response(blob, {
      status: 200,
      headers: {
        'content-type': res.headers.get('content-type') || 'application/octet-stream',
        'content-length': String(total),
        'x-sw-source': mode,
      },
    }));
    return { ok: true, blob, type: res.headers.get('content-type') || 'application/octet-stream' };
  } catch (err) {
    return { ok: false, error: signal.aborted ? 'aborted' : String(err) };
  }
}

/* ---------- 统计与广播 ---------- */
function wastedBytes() {
  let sum = 0;
  for (const [key, bytes] of Object.entries(stats.prewarmDownloaded)) {
    if (!stats.used[key]) sum += bytes;
  }
  return sum;
}

function summary() {
  const docsReady = [];
  const docsWarming = [];
  const docsUsed = [];
  const byDoc = {};
  for (const [key, state] of Object.entries(stats.assetState)) {
    const doc = docOf(key);
    if (!doc) continue;
    byDoc[doc] = byDoc[doc] || { ready: 0, warming: 0, failed: 0, skipped: 0, total: 0 };
    byDoc[doc].total += 1;
    if (state === 'used') docsUsed.push(doc);
    else if (state === 'ready') docsReady.push(doc);
    else if (state === 'warming') docsWarming.push(doc);
    if (byDoc[doc][state] !== undefined) byDoc[doc][state] += 1;
  }
  return {
    ...stats,
    // 失败后重试不算重复下载：只有同一资源成功下载过 2 次以上才是。
    duplicateNetwork: Object.values(stats.okFetches).filter((n) => n > 1).length,
    wastedBytes: wastedBytes(),
    prewarmPending: queue.length + activePrewarm,
    activePrewarm,
    peakPrewarm,
    queuePeak,
    acceptedBytes,
    limits,
    docsReady: [...new Set(docsReady)],
    docsUsed: [...new Set(docsUsed)],
    docsWarming: [...new Set(docsWarming)],
    byDoc,
  };
}

function broadcast() {
  const payload = { type: 'LAB_STATE', stats: summary(), at: Date.now() };
  self.clients.matchAll({ includeUncontrolled: true }).then((clients) => {
    for (const c of clients) c.postMessage(payload);
  });
}

function persist() {
  clearTimeout(persist.timer);
  persist.timer = setTimeout(async () => {
    try {
      const meta = await caches.open(META_CACHE);
      await meta.put(new Request(META_KEY), new Response(JSON.stringify(stats), {
        headers: { 'content-type': 'application/json' },
      }));
    } catch (err) { console.warn('persist failed', err); }
  }, 150);
}

function ensureMeta() {
  if (!metaLoaded) {
    metaLoaded = (async () => {
      try {
        const meta = await caches.open(META_CACHE);
        const res = await meta.match(new Request(META_KEY));
        if (res) stats = { ...emptyStats(), ...(await res.json()) };
      } catch (err) { console.warn('meta load failed', err); }
    })();
  }
  return metaLoaded;
}

/* ---------- 预热队列 ---------- */
function sanitizeLimits(raw) {
  const out = {};
  if (Number.isFinite(raw.concurrency) && raw.concurrency > 0) out.concurrency = Math.min(raw.concurrency, 64);
  if (Number.isFinite(raw.maxDocs) && raw.maxDocs > 0) out.maxDocs = Math.min(raw.maxDocs, 10);
  if (Number.isFinite(raw.budget) && raw.budget > 0) out.budget = Math.min(raw.budget, 64 * 1024 * 1024);
  return out;
}

function enqueue(doc, phase, assets, jobLimits) {
  limits = { ...limits, ...(jobLimits || {}) };
  const docKey = `${phase}:${doc}`;
  const tasks = [];
  let skippedCount = 0;
  let reason = '';

  // 预算按“整册”预占：一册要么整体接受，要么整体跳过，避免半册预热既占预算
  // 又缺内容。文档数上限与字节预算谁先触发，就按谁的原因记。
  const keys = assets.map((a) => canonicalKey(a.url));
  const docBytes = assets.reduce((n, a) => n + (a.bytes || 0), 0);
  const isNewDoc = !countedDocs.has(docKey);

  if (isNewDoc && countedDocs.size >= limits.maxDocs) {
    for (const key of keys) setState(key, stats.used[key] ? 'used' : 'skipped');
    skippedCount = keys.length;
    reason = '文档数达到上限';
  } else if (acceptedBytes + docBytes > limits.budget) {
    for (const key of keys) setState(key, stats.used[key] ? 'used' : 'skipped');
    skippedCount = keys.length;
    reason = '字节预算用尽';
  } else {
    // 同一册的“外壳 / 全量”两个阶段共享一次预算与一个文档名额；
    // 外壳已占过的字节不再重复计入，避免 shell 策略被重复扣预算。
    if (isNewDoc) countedDocs.add(docKey);
    const docCountedKey = `${doc}:accepted`;
    if (!countedBytes.has(docCountedKey)) {
      acceptedBytes += docBytes;
      countedBytes.add(docCountedKey);
    }
    const alreadyQueued = new Set(queue.map((t) => t.key));
    assets.forEach((asset, i) => {
      const key = keys[i];
      if (stats.used[key]) { setState(key, 'used'); return; }
      if (alreadyQueued.has(key)) {
        // 外壳阶段已经排过这批资源：全量阶段不重复入队，避免同一 URL 两条任务。
        return;
      }
      setState(key, 'warming');
      tasks.push({ key, url: asset.url, doc, phase, bytes: asset.bytes || 0 });
    });
  }

  for (const t of tasks) queue.push(t);
  pump();
  broadcast();
  if (reason) stats.lastSkip = { doc, reason, phase, at: Date.now() };
  return {
    accepted: tasks.length > 0,
    queuedCount: tasks.length,
    skippedCount,
    reason,
    limits,
    doc,
  };
}

function canonicalKey(url) {
  const path = new URL(url, self.location.origin).pathname;
  return path.replace(/\/+$/, '') + (path.endsWith('/') ? '/' : '');
}

function queueTaskStillQueued(task) {
  // 去重任务：同 key 的预热只允许一条在场。若已有 in-flight 或已排空则不再发。
  return !inflight.has(task.key);
}

function setState(key, state) {
  stats.assetState[key] = state;
}

// 预热启动前的安静窗口：预热点进入队列后先等 PREWARM_GRACE_MS，
// 期间用户若发生导航/请求，任务会被取消，避免“刚开始传就点了”造成重复下载。
const PREWARM_GRACE_MS = 500;

function pump() {
  while (activePrewarm < limits.concurrency && queue.length) {
    const task = queue.shift();
    activePrewarm += 1;
    peakPrewarm = Math.max(peakPrewarm, activePrewarm);
    runTask(task).finally(() => { activePrewarm -= 1; pump(); broadcast(); persist(); });
  }
  queuePeak = Math.max(queuePeak, queue.length + activePrewarm);
}

async function runTask(task) {
  // 任务从入队到真正开始之间，用户可能已经请求了同一 URL。
  // 此时它已算“用户请求”，不能再走预热；否则 attempts 会从 1 变 2。
  if (stats.used[task.key]) { setState(task.key, 'used'); return; }
  // 先等一个安静窗口：用户一旦点击/导航，本次预热就直接取消。
  await new Promise((r) => setTimeout(r, PREWARM_GRACE_MS));
  if (stats.used[task.key] || task.cancelled) { setState(task.key, stats.used[task.key] ? 'used' : 'aborted'); return; }
  if (!queueTaskStillQueued(task)) return;
  const cache = await caches.open(DOCS_CACHE);
  const hit = await cache.match(new Request(task.key));
  if (hit) {
    setState(task.key, stats.used[task.key] ? 'used' : 'ready');
    return;
  }
  const existing = inflight.get(task.key);
  if (existing) {
    if (existing.mode === 'user') stats.used[task.key] = true;
    await existing.promise;
    if (!stats.failed[task.key]) setState(task.key, stats.used[task.key] ? 'used' : 'ready');
    return;
  }
  const entry = newEntry(task.key, task.url, 'prewarm');
  const result = await entry.promise;
  if (result.error === 'aborted' && stats.used[task.key]) { setState(task.key, 'used'); return; }
  if (result.ok) {
    setState(task.key, stats.used[task.key] ? 'used' : 'ready');
  } else if (result.error === 'aborted') {
    setState(task.key, 'aborted');
  } else {
    stats.prewarmFailures += 1;
    stats.failed[task.key] = result.error;
    setState(task.key, 'failed');
  }
}

/* 用户请求命中在途预热：提升服务器优先级并复用这一条连接。 */
async function promoteInFlight(entry) {
  if (entry.mode === 'prewarm') {
    entry.mode = 'user';
    stats.preempted += 1;
  }
  try {
    await fetch('/__promote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: entry.key }),
    });
  } catch { /* 提升失败不影响下载 */ }
}

/* 用户点击/导航时，取消“与目标不在同一册”的预热传输，把带宽让给点击目标与目录。
 * 同一册的其余预热点（data.json、插图）保留继续传输，这样目标页后续请求
 * 可以直接复用这条连接，不会对同一块内容下载第二次。 */
function preemptUnrelated(keepKey) {
  const keepDoc = docOf(keepKey);
  for (const [key, entry] of inflight) {
    if (entry.mode !== 'prewarm' || key === keepKey) continue;
    if (keepDoc && docOf(key) === keepDoc) continue;
    entry.controller.abort();
  }
}

/* 用户导航到某册说明时，停止其他册的预热传输（腾出连接与带宽），
 * 但保留目标册正在进行的预热：目标页随后请求同一批资源时可以直接复用，
 * 满足“同一块内容只下载一次”。 */
function preemptOtherDocs(keepDoc) {
  let stopped = 0;
  for (const [key, entry] of inflight) {
    if (entry.mode !== 'prewarm') continue;
    if (keepDoc && docOf(key) === keepDoc) continue;
    entry.controller.abort();
    setState(key, 'aborted');
    stopped += 1;
  }
  let dropped = 0;
  for (let i = queue.length - 1; i >= 0; i--) {
    const doc = docOf(queue[i].key);
    if (keepDoc && doc === keepDoc) continue;
    if (!stats.used[queue[i].key]) setState(queue[i].key, 'aborted');
    queue.splice(i, 1);
    dropped += 1;
  }
  return { stopped, dropped };
}

/* 让所有预热传输立即停止（复位/切换策略时使用）。 */
function stopAllPrewarm() {
  let stopped = 0;
  for (const [key, entry] of inflight) {
    if (entry.mode !== 'prewarm') continue;
    entry.controller.abort();
    setState(key, 'aborted');
    stopped += 1;
  }
  // 清空还没开始的预热任务，避免导航期间又从队列起新连接
  const queuedDocs = new Set();
  for (const task of queue) queuedDocs.add(task.key);
  queue.length = 0;
  for (const key of queuedDocs) if (!stats.used[key]) setState(key, 'aborted');
  acceptedBytes = 0;
  countedDocs.clear();
  return stopped;
}

/* 从预热队列中移除同一 URL 的任务，避免用户请求之后它又从队列里发起第二次下载。 */
function dropQueued(key) {
  let dropped = 0;
  for (let i = queue.length - 1; i >= 0; i--) {
    if (queue[i].key === key) { queue.splice(i, 1); dropped += 1; }
  }
  return dropped;
}

async function userAsset(req, key) {
  stats.used[key] = true;
  dropQueued(key);

  // 命中在途预热：就地复用同一条连接，并把服务器侧优先级提升到 p1。
  // 这样同一块内容只下载一次，点击也不必等预热把剩余字节传完再重下。
  const existing = inflight.get(key);
  if (existing && existing.mode === 'prewarm') {
    await promoteInFlight(existing);
    const result = await existing.promise;
    if (result.ok) {
      if (stats.failed[key]) { delete stats.failed[key]; stats.recovered += 1; }
      setState(key, 'used');
      broadcast();
      return withSource(result, 'prewarm-promoted');
    }
    // 若预热在提升前已被中断（例如已经取消），退回普通用户请求
    if (result.error !== 'aborted') {
      stats.prewarmFailures += 1;
      stats.failed[key] = result.error;
    }
  }

  const cache = await caches.open(DOCS_CACHE);
  const hit = await cache.match(new Request(key));
  if (hit) {
    const len = Number(hit.headers.get('content-length')) || 0;
    stats.cacheHits += 1;
    stats.cacheHitBytes += len;
    stats.userRequests += 1;
    if (stats.failed[key]) { delete stats.failed[key]; stats.recovered += 1; }
    setState(key, 'used');
    broadcast();
    return withSource({ blob: await hit.blob(), type: hit.headers.get('content-type') }, 'cache');
  }

  preemptUnrelated(key);
  const entry = newEntry(key, req.url, 'user');
  const result = await entry.promise;
  if (result.ok) {
    setState(key, 'used');
    if (stats.failed[key]) { delete stats.failed[key]; stats.recovered += 1; }
    broadcast();
    return withSource(result, 'network');
  }
  return errorResponse(result.error);
}

function withSource(result, source) {
  return new Response(result.blob, {
    status: 200,
    headers: {
      'content-type': result.type || 'application/octet-stream',
      'x-sw-source': source,
    },
  });
}

function errorResponse(error) {
  return new Response(`资源加载失败：${error}`, {
    status: 503,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'x-sw-error': String(error) },
  });
}

/* ---------- 生命周期 ---------- */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const reply = (payload) => {
    event.source?.postMessage(payload);
    event.ports?.[0]?.postMessage(payload);
  };
  if (data.type === 'PREWARM') {
    event.waitUntil(ensureMeta().then(() => {
      reply({ type: 'PREWARM_RESULT', ...enqueue(data.doc, data.phase || 'full', data.assets || [], data.limits || {}) });
      persist();
    }));
  } else if (data.type === 'STOP_PREWARM') {
    event.waitUntil(ensureMeta().then(() => {
      const stopped = stopAllPrewarm();
      reply({ type: 'STOPPED', stopped });
      broadcast();
      persist();
    }));
  } else if (data.type === 'SET_LIMITS') {
    // 策略切换即时生效：新的并发/文档数/预算立刻应用到后续预热任务。
    event.waitUntil(ensureMeta().then(() => {
      limits = { ...limits, ...sanitizeLimits(data.limits || {}) };
      reply({ type: 'LIMITS_SET', limits });
      broadcast();
    }));
  } else if (data.type === 'GET_STATS') {
    event.waitUntil(ensureMeta().then(() => reply({ type: 'STATS', stats: summary() })));
  } else if (data.type === 'RESET') {
    event.waitUntil((async () => {
      for (const entry of inflight.values()) entry.controller.abort();
      inflight.clear();
      queue.length = 0;
      activePrewarm = 0;
      peakPrewarm = 0;
      queuePeak = 0;
      countedDocs.clear();
      countedBytes.clear();
      acceptedBytes = 0;
      limits = { ...LIMIT_DEFAULTS };
      stats = emptyStats();
      await caches.delete(DOCS_CACHE);
      await caches.delete(META_CACHE);
      metaLoaded = Promise.resolve();
      reply({ type: 'RESET_DONE' });
      broadcast();
    })());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith('/docs/') || url.pathname.endsWith('/manifest.json')) return;

  const key = url.pathname.replace(/\/+$/, '') + (url.pathname.endsWith('/') ? '/' : '');

  // 预热请求由 SW 内部发起，不会走这里；防御性处理直接到达的预热请求
  if (req.headers.get('x-prewarm') === '1') {
    event.respondWith((async () => {
      await ensureMeta();
      const cache = await caches.open(DOCS_CACHE);
      const hit = await cache.match(new Request(key));
      if (hit) return hit;
      const entry = newEntry(key, url.href, 'prewarm');
      const result = await entry.promise;
      return result.ok ? withSource(result, 'prewarm-direct') : errorResponse(result.error);
    })());
    return;
  }

  event.respondWith((async () => {
    await ensureMeta();
    if (req.mode === 'navigate') {
      // 导航请求优先：让出其他册的预热带宽；目标册的预热保留，稍后按 URL 复用。
      const doc = docOf(key);
      preemptOtherDocs(doc);
      broadcast();
    }
    return userAsset(req, key);
  })());
});

ensureMeta();
