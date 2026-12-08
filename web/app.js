'use strict';

/**
 * 虚构浮雕展页：三部位讲解的状态机
 *
 * 输入路径：
 *   - 鼠标（pointerType === 'mouse'）：进入热点停留 DWELL_MS 后“预取”，离开即取消停留
 *   - 键盘：Tab 仅移动焦点（不产生任何请求），Enter / Space 触发原生 click
 *   - 触屏：tap 触发原生 click；滚动不触发 click，也不做任何预取
 *
 * 资源阶段（每个部位独立、可观测）：
 *   idle -> prefetching -> ready -> opening -> open
 * 任何阶段出错 -> error
 *
 * 不变量：
 *   1. 每个部位的网络请求至多一份（in-flight Promise 复用 + 结果缓存）
 *   2. openGeneration 单调递增，过期的异步结果不渲染，最后选择的部位胜出
 *   3. 预取只是“准备”，绝不自动展开面板
 */

const PARTS = ['mountain', 'figures', 'water'];
const PART_NAMES = {
  mountain: '山峦纹样',
  figures: '人物队列',
  water: '水波纹带',
};
const DWELL_MS = 300;

/** @type {Record<string, {state: string, data?: object, startedAt?: number}>} */
const partState = {};
for (const p of PARTS) partState[p] = { state: 'idle' };

/** 每个部位至多一个 in-flight 请求；完成后保留 data 缓存 */
const inflight = new Map();
const cache = new Map();

let openGeneration = 0;
let activePart = null;
const events = [];

function now() { return Math.round(performance.now()); }

function logEvent(type, part, extra) {
  const entry = { t: now(), type, part, ...(extra || {}) };
  events.push(entry);
  performance.mark(`${type}:${part ?? 'global'}`);
}

/* ---------------- DOM 引用 ---------------- */

const panel = document.getElementById('detail-panel');
const placeholder = panel.querySelector('[data-role="placeholder"]');
const loadingBox = panel.querySelector('[data-role="loading"]');
const loadingText = panel.querySelector('[data-role="loading-text"]');
const bodyBox = panel.querySelector('[data-role="body"]');
const titleEl = panel.querySelector('[data-role="title"]');
const contentEl = panel.querySelector('[data-role="content"]');
const sourceEl = panel.querySelector('[data-role="source"]');
const stateLabelEl = panel.querySelector('[data-role="state-label"]');
const statusList = document.getElementById('status-list');
const hotspots = new Map(
  [...document.querySelectorAll('.hotspot')].map((el) => [el.dataset.part, el])
);

/* 状态条：每个部位一行，阶段实时更新 */
const rowStateEls = {};
for (const part of PARTS) {
  const li = document.createElement('li');
  li.className = 'status-item';
  li.innerHTML =
    `<span class="status-item__name">${PART_NAMES[part]}</span>` +
    `<span class="status-item__state" data-state="idle">idle</span>`;
  statusList.appendChild(li);
  rowStateEls[part] = li.querySelector('.status-item__state');
}

function setPartState(part, state) {
  partState[part].state = state;
  const el = rowStateEls[part];
  el.dataset.state = state;
  el.textContent = state;
}

function setPanelState(state) {
  panel.dataset.state = state;
}

/* ---------------- 资源层：去重的独立资源请求 ---------------- */

function loadPart(part, reason) {
  // 1) 已缓存：直接复用，零新增请求
  if (cache.has(part)) return Promise.resolve(cache.get(part));
  // 2) 在途：复用同一个 Promise，重复点击 / 预取与打开交错都不会发第二份
  if (inflight.has(part)) return inflight.get(part);

  const url = `api/parts/${part}.json`;
  logEvent('request:start', part, { reason, url });
  if (reason === 'prefetch') {
    setPartState(part, 'prefetching');
  } else if (partState[part].state === 'idle') {
    setPartState(part, 'opening');
  }
  partState[part].startedAt = now();

  const promise = fetch(url, { headers: { Accept: 'application/json' } })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      cache.set(part, data);
      inflight.delete(part);
      logEvent('request:end', part, { reason, cached: true });
      // 预取完成且当前未展示：进入 ready（准备就绪，等待真正使用）
      if (activePart !== part) {
        setPartState(part, 'ready');
      }
      return data;
    })
    .catch((err) => {
      inflight.delete(part);
      setPartState(part, 'error');
      logEvent('request:error', part, { message: String(err) });
      throw err;
    });

  inflight.set(part, promise);
  return promise;
}

/* ---------------- 渲染层：竞态保护 ---------------- */

function render(part, data, generation, reason) {
  // 过期结果丢弃：用户已经改选别的部位
  if (generation !== openGeneration || activePart !== part) {
    logEvent('render:stale-discarded', part, { generation, openGeneration });
    return;
  }

  // 收起其它热点的展开标记
  for (const [p, el] of hotspots) el.setAttribute('aria-expanded', String(p === part));

  placeholder.hidden = true;
  loadingBox.hidden = true;
  bodyBox.hidden = false;

  titleEl.textContent = data.title;
  contentEl.textContent = data.content;
  sourceEl.textContent = `api/parts/${part}.json`;
  stateLabelEl.textContent = reason === 'prefetch' ? 'ready(预取) → open' : 'open';

  setPartState(part, 'open');
  setPanelState('open');
  logEvent('render:done', part, { generation });
}

function openPart(part, reason) {
  if (!PARTS.includes(part)) return;
  const generation = ++openGeneration;
  activePart = part;
  logEvent('open:start', part, { reason, generation });

  // 先前展示的部位退回 ready（数据仍在缓存）
  for (const p of PARTS) {
    if (p !== part && partState[p].state === 'open') setPartState(p, 'ready');
  }
  for (const [p, el] of hotspots) {
    el.setAttribute('aria-expanded', String(p === part));
  }

  const alreadyReady = cache.has(part);
  setPanelState(alreadyReady ? 'open' : 'opening');
  if (!alreadyReady) {
    // 正在预取中 -> opening；否则由 loadPart 标记 opening（首发起）
    if (partState[part].state === 'prefetching') setPartState(part, 'opening');
    placeholder.hidden = true;
    bodyBox.hidden = true;
    loadingBox.hidden = false;
    loadingText.textContent =
      partState[part].state === 'prefetching'
        ? '讲解正在预载中，即将完成…'
        : '正在打开讲解…';
  }

  loadPart(part, reason)
    .then((data) => render(part, data, generation, reason))
    .catch(() => {
      if (generation !== openGeneration) return;
      placeholder.hidden = true;
      bodyBox.hidden = true;
      loadingBox.hidden = false;
      loadingText.textContent = '讲解加载失败，请重试。';
      setPanelState('error');
    });
}

/* ---------------- 输入层：三条路径 ---------------- */

const dwellTimers = new Map();

function schedulePrefetch(el) {
  const part = el.dataset.part;
  clearTimeout(dwellTimers.get(part));
  logEvent('dwell:start', part);
  dwellTimers.set(part, setTimeout(() => {
    dwellTimers.delete(part);
    // 停留结束时若已缓存 / 在途，loadPart 内部自动去重
    if (!cache.has(part) && !inflight.has(part)) {
      logEvent('dwell:fire', part);
      loadPart(part, 'prefetch').catch(() => {});
    }
  }, DWELL_MS));
}

function cancelPrefetch(el) {
  const part = el.dataset.part;
  if (dwellTimers.has(part)) {
    clearTimeout(dwellTimers.get(part));
    dwellTimers.delete(part);
    logEvent('dwell:cancel', part);
  }
  // 在途的预取不打断：它会自然完成并入缓存，但绝不自动展开面板
}

for (const el of hotspots.values()) {
  const part = el.dataset.part;

  // 仅鼠标停留才预取；触屏 pointerenter 不安排任何预取
  el.addEventListener('pointerenter', (e) => {
    if (e.pointerType === 'mouse') schedulePrefetch(el);
  });
  el.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse') cancelPrefetch(el);
  });
  el.addEventListener('pointercancel', () => cancelPrefetch(el));

  // 统一激活：鼠标 click / 触屏 tap / 键盘 Enter·Space 都走这里
  el.addEventListener('click', () => openPart(part, 'activate'));

  // 显式保证：键盘焦点移动本身不产生请求、不展开
  el.addEventListener('focus', () => logEvent('focus', part));
  el.addEventListener('blur', () => logEvent('blur', part));
}

/* ---------------- 测试 / 观测接口 ---------------- */

window.__exhibit = {
  PARTS,
  PART_NAMES,
  DWELL_MS,
  getStates: () => Object.fromEntries(PARTS.map((p) => [p, partState[p].state])),
  getActivePart: () => activePart,
  getPanelState: () => panel.dataset.state,
  getCacheKeys: () => [...cache.keys()],
  getInflightKeys: () => [...inflight.keys()],
  getEvents: () => events,
  // 供测试直接驱动
  openPart: (p) => openPart(p, 'test'),
  prefetch: (p) => loadPart(p, 'prefetch').catch(() => {}),
};
