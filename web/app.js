/* 岩壁复盘 —— 前端逻辑（原生 JS，无构建、无外部依赖）。
 *
 * 关键不变量：
 *  - 滑块 input 处理里只做 O(1) 的读数更新，帧图异步加载，绝不阻塞回显；
 *  - 每个帧面板有单调 seq，迟到的旧请求结果在提交前被丢弃（快速拖动/切换记录）；
 *  - 缺失侧清空 <img> 并显示明确原因，绝不保留上一个动作的图；
 *  - 意见按 (routeId, sessionId, frame) 持久化，重开可精确回到原原始帧。
 */
'use strict';

const DEFAULT_MISSING = '这次记录在该位置没有对应画面';
const STORE_KEY = 'climb-review:v1';
const NET_LIMIT = 300;

/* ---------------- 小工具 ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const enc = encodeURIComponent;

function escapeHTML(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2200);
}

async function apiJSON(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  let data = null;
  try { data = await res.json(); } catch { /* 非 JSON 错误页 */ }
  if (!res.ok) throw new Error(data && data.error ? data.error : `HTTP ${res.status}`);
  return data;
}

/* ---------------- 本机持久化（意见 + 上次位置） ---------------- */
function loadStore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const data = raw ? JSON.parse(raw) : {};
    return {
      notes: Array.isArray(data.notes) ? data.notes : [],
      last: data.last && typeof data.last === 'object' ? data.last : {},
    };
  } catch {
    return { notes: [], last: {} };
  }
}
const store = loadStore();
let saveTimer = 0;
function saveStoreNow() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
    return true;
  } catch {
    toast('浏览器本地存储不可用，意见没有保存');
    return false;
  }
}
function persistLastSoon(key, step) {
  store.last[key] = step;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveStoreNow, 400);
}
window.addEventListener('beforeunload', () => { try { saveStoreNow(); } catch { /* ignore */ } });

/* ---------------- 全局状态 ---------------- */
let catalog = null;
const state = {
  view: 'catalog',
  routeId: null,
  route: null,
  pair: { a: null, b: null },
  align: null,
  step: 0,
  alignToken: 0,
  alignPending: false,
};

/* ---------------- 帧缓存 + 真实请求记录 ---------------- */
const frameCache = new Map(); // url -> {status:'ready', blobUrl, wireBytes, ms} | {status:'loading', promise}
const netEntries = [];
const netDrawer = $('#net-drawer');
const netLogBody = $('#net-log');
const netSummary = $('#net-summary');
let netRenderQueued = false;

function frameURL(routeId, sid, f) {
  return `/api/frame?route=${enc(routeId)}&session=${enc(sid)}&f=${f}`;
}

function logNet(entry) {
  netEntries.push(entry);
  if (netEntries.length > NET_LIMIT) netEntries.shift();
  updateNetSummary();
  if (netDrawer.open && !netRenderQueued) {
    netRenderQueued = true;
    setTimeout(() => { netRenderQueued = false; renderNetLog(); }, 120);
  }
}

function updateNetSummary() {
  const ok = netEntries.filter((e) => e.ok);
  const bytes = ok.reduce((sum, e) => sum + (e.wireBytes || e.bytes || 0), 0);
  const visible = ok.filter((e) => e.kind === 'visible').length;
  netSummary.textContent = `真实请求 ${ok.length} 张（当前帧 ${visible}）· 传输 ${(bytes / 1024).toFixed(1)} KiB`;
}

function renderNetLog() {
  const rows = netEntries.slice(-120).reverse().map((e) => {
    const time = new Date(e.t);
    const hh = String(time.getHours()).padStart(2, '0');
    const mm = String(time.getMinutes()).padStart(2, '0');
    const ss = String(time.getSeconds()).padStart(2, '0');
    const ms = String(time.getMilliseconds()).padStart(3, '0');
    const size = e.ok ? `${((e.wireBytes || e.bytes || 0) / 1024).toFixed(1)} KiB` : '—';
    const dur = e.ms != null ? `${Math.round(e.ms)} ms` : '—';
    const url = `/api/frame?route=${enc(state.routeId || '')}&session=${enc(e.sid || '')}&f=${e.frame}`;
    return `<tr>
      <td>${hh}:${mm}:${ss}.${ms}</td>
      <td>${escapeHTML(e.side || '')}</td>
      <td>${e.frame == null ? '—' : '#' + e.frame}</td>
      <td class="${e.ok ? 'net-ok' : 'net-fail'}">${e.ok ? '200' : '失败'}</td>
      <td>${size}</td><td>${dur}</td>
      <td class="net-url">${escapeHTML(url)}</td>
    </tr>`;
  });
  netLogBody.innerHTML = rows.join('');
}

/** 取帧：同一 URL 去重；成功后缓存 blob URL。所有真实请求都会进请求记录。 */
function loadFrame(url, meta) {
  const cached = frameCache.get(url);
  if (cached && cached.status === 'ready') return Promise.resolve(cached.blobUrl);
  if (cached && cached.status === 'loading') return cached.promise;

  const started = performance.now();
  const promise = (async () => {
    const res = await fetch(url, { cache: 'default' });
    if (!res.ok) throw new Error(`帧请求 HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const wireBytes = Number(res.headers.get('content-length')) || buf.byteLength;
    const blob = new Blob([buf], { type: 'image/svg+xml' });
    const blobUrl = URL.createObjectURL(blob);
    frameCache.set(url, { status: 'ready', blobUrl, wireBytes, ms: performance.now() - started });
    logNet({ ...meta, t: Date.now(), ok: true, wireBytes, bytes: buf.byteLength, ms: performance.now() - started });
    return blobUrl;
  })().catch((err) => {
    frameCache.delete(url);
    logNet({ ...meta, t: Date.now(), ok: false, error: String(err) });
    throw err;
  });
  frameCache.set(url, { status: 'loading', promise });
  return promise;
}

/* ---------------- DOM 引用：两个帧面板 ---------------- */
function paneRefs(side) {
  const root = $(`.pane[data-pane="${side}"]`);
  return {
    side, root,
    title: $('[data-session-title]', root),
    meta: $('[data-session-meta]', root),
    addBtn: $('[data-note-add]', root),
    viewport: $('[data-viewport]', root),
    img: $('[data-frame-img]', root),
    loading: $('[data-loading]', root),
    missing: $('[data-missing]', root),
    reason: $('[data-missing-reason]', root),
    readout: $('[data-frame-readout]', root),
    total: $('[data-frame-total]', root),
    status: $('[data-pane-state]', root),
    editor: $('[data-note-editor]', root),
    text: $('[data-note-text]', root),
    save: $('[data-note-save]', root),
    cancel: $('[data-note-cancel]', root),
    chips: $('[data-note-chips]', root),
    seq: 0,
    committed: null,
    chipKey: '',
  };
}
const panes = { a: paneRefs('a'), b: paneRefs('b') };

/* ---------------- 视图切换 ---------------- */
const catalogView = $('#catalog-view');
const compareView = $('#compare-view');
const compareLoading = $('#compare-loading');
const scrubber = $('#scrubber');
const stepPosition = $('#step-position');
const stepTitle = $('#step-title');
const railList = $('#rail-list');
const ticksBox = $('#scrub-ticks');
const pairA = $('#pair-a');
const pairB = $('#pair-b');
const railButtons = new Map();

function showView(name) {
  state.view = name;
  catalogView.classList.toggle('hidden', name !== 'catalog');
  compareView.classList.toggle('hidden', name !== 'compare');
}

/* ---------------- 目录页渲染 ---------------- */
function sessionShortDate(s) {
  const parts = (s.date || '').split('-');
  return parts.length === 3 ? `${parts[1]}-${parts[2]}` : s.date;
}

function sessionOptions(route, selectedId) {
  return route.sessions.map((s) =>
    `<option value="${escapeHTML(s.id)}"${s.id === selectedId ? ' selected' : ''}>${escapeHTML(s.date)} ${escapeHTML(s.weekday || '')} · ${escapeHTML(s.title)}</option>`
  ).join('');
}

function renderCatalog() {
  const host = $('#route-cards');
  host.innerHTML = catalog.routes.map((route) => {
    const optsA = sessionOptions(route, route.sessions[0].id);
    const optsB = sessionOptions(route, route.sessions[1] ? route.sessions[1].id : route.sessions[0].id);

    const moveRows = route.moves.map((m) => {
      const frames = route.sessions.map((s, idx) => {
        const cls = idx === 0 ? 'mf-a' : idx === 1 ? 'mf-b' : 'mf-c';
        const date = sessionShortDate(s);
        if (m.id in (s.moveFrames || {})) {
          return `<span class="mf ${cls}"><span class="mf-date">${escapeHTML(date)}</span>#${s.moveFrames[m.id]}</span>`;
        }
        if ((s.skipped || []).includes(m.id)) {
          return `<span class="mf mf-skip"><span class="mf-date">${escapeHTML(date)}</span>跳过</span>`;
        }
        return `<span class="mf"><span class="mf-date">${escapeHTML(date)}</span>无</span>`;
      }).join('');
      return `<li class="move-dir-item">
        <button type="button" class="move-jump" data-move="${escapeHTML(m.id)}" data-route="${escapeHTML(route.id)}"
          title="用下方所选两次记录对照该动作">
          <span class="move-code">${escapeHTML(m.code)}</span>
          <span class="move-name">${escapeHTML(m.name)}</span>
          <span class="move-frames">${frames}</span>
        </button>
      </li>`;
    }).join('');

    return `<article class="route-card" data-route-id="${escapeHTML(route.id)}">
      <div class="route-card-head">
        <div>
          <h3>${escapeHTML(route.name)}</h3>
          <p class="route-meta">${escapeHTML(route.grade)} · ${escapeHTML(route.gym)} · 定线 ${escapeHTML(route.setter)} · ${route.wallHeightM}m · 更新 ${escapeHTML(route.updated)}</p>
        </div>
        <span class="grade-badge">${escapeHTML(route.grade)}</span>
      </div>
      <p class="route-summary">${escapeHTML(route.summary || '')}</p>
      <ol class="move-dir">${moveRows}</ol>
      <div class="candidate-row">
        <label>试做记录一
          <select id="cat-a-${escapeHTML(route.id)}" aria-label="${escapeHTML(route.name)} 记录一">${optsA}</select>
        </label>
        <label>试做记录二
          <select id="cat-b-${escapeHTML(route.id)}" aria-label="${escapeHTML(route.name)} 记录二">${optsB}</select>
        </label>
        <button type="button" class="btn primary" data-enter="${escapeHTML(route.id)}">开始两次对照 →</button>
      </div>
      <p class="candidate-hint">目录只含动作与帧号索引；进入对照后才请求当前定位点附近的帧图。</p>
    </article>`;
  }).join('');
  renderNotesList();
}

function catPair(routeId) {
  const a = $(`#cat-a-${CSS.escape(routeId)}`);
  const b = $(`#cat-b-${CSS.escape(routeId)}`);
  return { a: a ? a.value : null, b: b ? b.value : null };
}

/* ---------------- 意见列表（目录页） ---------------- */
function renderNotesList(highlightId) {
  const host = $('#notes-list');
  $('#notes-count').textContent = `${store.notes.length} 条`;
  if (!store.notes.length) {
    host.innerHTML = `<div class="notes-empty">还没有帧意见。进入任意路线的两次对照，在某一侧帧下方点「✎ 写意见」即可保存。</div>`;
    return;
  }
  const routeName = (id) => (catalog?.routes.find((r) => r.id === id)?.name) || id;
  const sorted = store.notes.slice().sort((x, y) => y.ts - x.ts);
  host.innerHTML = sorted.map((n) => {
    const s = catalog?.routes.find((r) => r.id === n.routeId)?.sessions.find((x) => x.id === n.sid);
    const date = s ? s.date : n.sid;
    return `<article class="note-card ${n.id === highlightId ? 'is-highlight' : ''}" data-note-id="${escapeHTML(n.id)}">
      <div class="note-meta">
        <span class="route-tag">${escapeHTML(routeName(n.routeId))}</span>
        <span>${escapeHTML(date)}</span>
        <span class="note-frame">原始帧 #${n.frame}</span>
      </div>
      <p class="note-text">${escapeHTML(n.text)}</p>
      <div class="note-actions">
        <button type="button" class="btn primary tiny" data-jump-note="${escapeHTML(n.id)}">定位到原来那一帧</button>
        <button type="button" class="btn ghost tiny" data-del-note="${escapeHTML(n.id)}">删除</button>
      </div>
    </article>`;
  }).join('');
}

/* ---------------- 对照页：选择器 / 目录 / 刻度 ---------------- */
function populatePairSelects(route, a, b) {
  const opts = route.sessions.map((s) =>
    `<option value="${escapeHTML(s.id)}">${escapeHTML(s.date)} ${escapeHTML(s.weekday || '')} · ${escapeHTML(s.title)}（${s.frameCount} 帧）</option>`
  ).join('');
  pairA.innerHTML = opts;
  pairB.innerHTML = opts;
  pairA.value = a;
  pairB.value = b;
}

function badgeFor(entry) {
  if (entry.type === 'marker') return '<span class="rail-badge b-marker">共有标记</span>';
  if (entry.type === 'hold') return '<span class="rail-badge b-hold">停住</span>';
  if (entry.type === 'clip') return '<span class="rail-badge b-clip">单侧片段</span>';
  return '<span class="rail-badge b-move">动作</span>';
}

function railMetaHTML(entry, step) {
  const out = [];
  ['a', 'b'].forEach((side, idx) => {
    const sid = state.align.sessions[idx].id;
    const f = step.frames ? step.frames[sid] : undefined;
    if (f == null) out.push(`<span class="rf-miss">${side.toUpperCase()} 无画面</span>`);
    else out.push(`<span class="rf-${side}">${side.toUpperCase()} #${f}</span>`);
  });
  return out.join('');
}

function renderRail(align) {
  railList.innerHTML = '';
  railButtons.clear();
  let lastGroup = null;
  for (const e of align.entries) {
    if (e.group && e.group !== lastGroup) {
      const g = document.createElement('div');
      g.className = 'rail-group';
      g.textContent = e.group;
      railList.appendChild(g);
      lastGroup = e.group;
    }
    const step = align.steps[e.step];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rail-entry';
    btn.dataset.step = String(e.step);
    btn.dataset.entry = e.id;
    btn.innerHTML = `<span class="rail-entry-top">${badgeFor(e)}<span class="rail-entry-title">${escapeHTML(e.title)}</span></span>
      <span class="rail-entry-frames">${railMetaHTML(e, step)}</span>`;
    btn.addEventListener('click', () => setStep(e.step, { scrollRail: true }));
    railList.appendChild(btn);
    railButtons.set(e.id, btn);
  }
}

function renderTicks(align) {
  ticksBox.innerHTML = '';
  const max = Math.max(1, align.steps.length - 1);
  for (const e of align.entries) {
    const t = document.createElement('button');
    t.type = 'button';
    t.className = `tick ${e.type === 'marker' ? 't-marker' : 't-special'}`;
    t.style.left = `${(e.step / max) * 100}%`;
    t.title = `${e.title}（定位点 ${e.step + 1}）`;
    t.setAttribute('aria-label', t.title);
    t.addEventListener('click', () => setStep(e.step));
    ticksBox.appendChild(t);
  }
}

/* ---------------- 核心：拖动定位 + 两侧帧渲染 ---------------- */
function statusFor(step, sid) {
  if (step.kind === 'marker') return '共有动作标记';
  if (step.kind === 'hold') return '该侧停住区间';
  if (step.kind === 'clip') return step.owner === sid ? '该侧独有片段' : '非该侧片段';
  if (step.kind === 'move') return step.moveId ? `规范动作 ${step.moveId}` : '动作定位';
  return '行进过渡';
}

function renderChips(side) {
  const p = panes[side];
  const sid = state.pair[side];
  const f = p.img.dataset.frame ? Number(p.img.dataset.frame) : null;
  const key = f == null ? 'none' : `${state.routeId}|${sid}|${f}|${store.notes.length}`;
  if (p.chipKey === key) return;
  p.chipKey = key;
  const notes = f == null ? [] : store.notes.filter(
    (n) => n.routeId === state.routeId && n.sid === sid && n.frame === f
  );
  p.chips.innerHTML = notes.map((n) => `<li class="note-chip" data-note-id="${escapeHTML(n.id)}">
      <span class="nc-text">${escapeHTML(n.text)}</span>
      <button type="button" class="nc-del" data-del-note="${escapeHTML(n.id)}" aria-label="删除这条意见">×</button>
    </li>`).join('');
  const addBtn = p.addBtn;
  addBtn.textContent = notes.length ? `✎ 意见 ${notes.length}` : '✎ 写意见';
}

function renderPaneFrame(side, step) {
  const p = panes[side];
  const sid = state.pair[side];
  p.seq += 1;
  const seq = p.seq;

  const hasFrame = step.frames && Object.prototype.hasOwnProperty.call(step.frames, sid);
  const f = hasFrame ? step.frames[sid] : null;

  // —— 同步回显：拖动时读数与归属立即更新，不等待帧网络 ——
  if (f == null) {
    p.readout.textContent = '—';
    p.total.textContent = '';
    p.status.textContent = '该侧无对应画面';
    p.status.className = 'pane-state state-missing';
    p.img.classList.add('is-hidden');
    p.img.removeAttribute('src'); // 关键：清掉上一个动作的图
    p.img.dataset.frame = '';
    p.img.dataset.sid = '';
    p.img.dataset.targetFrame = '';
    p.missing.hidden = false;
    p.loading.hidden = true;
    p.loading.onclick = null;
    p.reason.textContent = (step.missing && step.missing[sid]) || DEFAULT_MISSING;
    p.committed = null;
    p.chipKey = '';
    renderChips(side);
    return;
  }

  p.missing.hidden = true;
  p.reason.textContent = '';
  p.readout.textContent = `#${f}`;
  const sess = state.align.sessions.find((s) => s.id === sid);
  p.total.textContent = sess ? `/ ${sess.frameCount - 1} 帧` : '';
  p.status.textContent = statusFor(step, sid);
  p.status.className = 'pane-state' + (
    step.kind === 'hold' ? ' state-hold' : step.kind === 'marker' ? ' state-marker' : ''
  );
  p.loading.textContent = '帧加载中…';
  p.loading.hidden = false;
  p.loading.onclick = null;
  p.img.dataset.sid = sid;
  p.img.dataset.targetFrame = String(f);

  const url = frameURL(state.routeId, sid, f);
  loadFrame(url, { side: side.toUpperCase(), sid, frame: f, kind: 'visible' })
    .then((blobUrl) => {
      // 令牌校验：快速拖动或切换记录后，迟到的旧结果一律不得提交到当前面板。
      if (seq !== p.seq) return;
      p.img.src = blobUrl;
      p.img.dataset.frame = String(f);
      p.img.classList.remove('is-hidden');
      p.loading.hidden = true;
      p.committed = { sid, frame: f };
      renderChips(side);
      maybeHighlightNote();
    })
    .catch(() => {
      if (seq !== p.seq) return;
      p.loading.textContent = '帧加载失败，点此重试';
      p.loading.hidden = false;
      p.loading.style.pointerEvents = 'auto';
      p.loading.onclick = () => {
        p.loading.onclick = null;
        p.loading.style.pointerEvents = '';
        renderPaneFrame(side, state.align.steps[state.step]);
      };
    });
  renderChips(side);
}

function updateRailActive(step) {
  let activeId = null;
  for (const e of state.align.entries) {
    if (e.step <= state.step) activeId = e.id;
    else break;
  }
  railButtons.forEach((btn, id) => btn.classList.toggle('active', id === activeId));
}

function renderStep() {
  const al = state.align;
  if (!al) return;
  const step = al.steps[state.step];
  scrubber.max = String(al.steps.length - 1);
  scrubber.value = String(state.step);
  scrubber.setAttribute('aria-valuetext', `${step.title}，定位点 ${state.step + 1}`);
  stepPosition.textContent = `定位点 ${state.step + 1} / ${al.steps.length}`;
  stepTitle.textContent = step.title;
  updateRailActive(step);
  renderPaneFrame('a', step);
  renderPaneFrame('b', step);
  schedulePrefetch();
}

function setStep(i, opts = {}) {
  const al = state.align;
  if (!al || state.alignPending) return; // 记录切换后的对齐重载窗口内不接受旧轨道定位
  state.step = Math.max(0, Math.min(al.steps.length - 1, Number(i) | 0));
  renderStep();
  persistLastSoon(pairKey(state.routeId, state.pair.a, state.pair.b), state.step);
  if (opts.scrollRail) {
    const active = railButtons.get([...railButtons.keys()].find((id) => {
      const b = railButtons.get(id);
      return b.classList.contains('active');
    }));
    active?.scrollIntoView({ block: 'nearest', behavior: 'auto' });
  }
}

/* ---------------- 附近帧预取（只取当前附近必要帧） ---------------- */
let prefetchQueued = false;
function schedulePrefetch() {
  if (prefetchQueued) return;
  prefetchQueued = true;
  const run = () => {
    prefetchQueued = false;
    prefetchAround(state.step);
  };
  if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 150 });
  else setTimeout(run, 0);
}
function prefetchAround(i) {
  const al = state.align;
  if (!al) return;
  for (const d of [1, -1, 2, -2]) {
    const st = al.steps[i + d];
    if (!st) continue;
    for (const side of ['a', 'b']) {
      const sid = state.pair[side];
      const f = st.frames ? st.frames[sid] : undefined;
      if (f == null) continue;
      const url = frameURL(state.routeId, sid, f);
      if (!frameCache.has(url)) {
        loadFrame(url, { side: side.toUpperCase(), sid, frame: f, kind: 'prefetch' }).catch(() => {});
      }
    }
  }
}

/* ---------------- 打开对照（含深链 / 意见恢复） ---------------- */
function pairKey(routeId, a, b) { return `${routeId}|${a}|${b}`; }

function resolveFrameStep(align, sid, frame) {
  for (const st of align.steps) {
    if (st.frames && st.frames[sid] === frame) return st.i;
  }
  let best = null;
  for (const st of align.steps) {
    const f = st.frames && st.frames[sid];
    if (f == null) continue;
    const d = Math.abs(f - frame);
    if (best === null || d < best[0]) best = [d, st.i];
  }
  return best ? best[1] : null;
}

let pendingHighlightNoteId = null;
function maybeHighlightNote() {
  if (!pendingHighlightNoteId) return;
  const id = pendingHighlightNoteId;
  const chip = $(`.note-chip[data-note-id="${CSS.escape(id)}"]`);
  if (chip) {
    chip.classList.add('is-highlight');
    chip.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    setTimeout(() => chip.classList.remove('is-highlight'), 2600);
    pendingHighlightNoteId = null;
  }
}

async function openCompare(routeId, a, b, opts = {}) {
  const route = catalog?.routes.find((r) => r.id === routeId);
  if (!route) { location.hash = '#/'; return; }
  state.routeId = routeId;
  state.route = route;
  state.pair = { a, b };
  showView('compare');
  $('#compare-route-name').textContent = route.name;
  $('#compare-route-meta').textContent =
    `${route.grade} · ${route.gym} · 定线 ${route.setter} · ${route.moves.length} 个规范动作`;
  populatePairSelects(route, a, b);
  compareLoading.classList.remove('hidden');
  compareLoading.textContent = '正在按共有标记建立对齐…';

  const token = ++state.alignToken;
  state.alignPending = true;
  let align;
  try {
    align = await apiJSON(`/api/align?route=${enc(routeId)}&a=${enc(a)}&b=${enc(b)}`);
  } catch (err) {
    if (token === state.alignToken) {
      state.alignPending = false;
      compareLoading.textContent = `对齐数据加载失败：${err.message}`;
    }
    return;
  }
  // 切换记录/快速改选时，旧的对齐响应不能覆盖新状态。
  if (token !== state.alignToken) return;

  state.alignPending = false;
  state.align = align;
  panes.a.title.textContent = align.sessions[0].title;
  panes.a.meta.textContent = `${align.sessions[0].date} ${align.sessions[0].weekday || ''} · 共 ${align.sessions[0].frameCount} 帧 · ${align.sessions[0].fps}fps`;
  panes.b.title.textContent = align.sessions[1].title;
  panes.b.meta.textContent = `${align.sessions[1].date} ${align.sessions[1].weekday || ''} · 共 ${align.sessions[1].frameCount} 帧 · ${align.sessions[1].fps}fps`;
  renderRail(align);
  renderTicks(align);

  let target = 0;
  let noteToOpen = null;
  if (opts.noteId) {
    const n = store.notes.find((x) => x.id === opts.noteId);
    if (n && n.routeId === routeId) {
      const idx = resolveFrameStep(align, n.sid, n.frame);
      if (idx != null) { target = idx; noteToOpen = n; }
    }
  } else if (opts.moveId) {
    const e = align.entries.find((x) => x.moveId === opts.moveId);
    if (e) target = e.step;
  } else {
    const saved = store.last[pairKey(routeId, a, b)];
    if (Number.isInteger(saved) && saved >= 0 && saved < align.steps.length) target = saved;
    else {
      const firstMarker = align.entries.find((e) => e.type === 'marker');
      target = firstMarker ? firstMarker.step : 0;
    }
  }

  state.step = target;
  compareLoading.classList.add('hidden');
  renderStep();

  if (noteToOpen) {
    pendingHighlightNoteId = noteToOpen.id;
    const side = noteToOpen.sid === state.pair.a ? 'a' : 'b';
    const p = panes[side];
    // 等该帧图片提交后高亮对应意见 chip；同时给一次明确的找回反馈。
    setTimeout(maybeHighlightNote, 120);
    toast(`已找回 ${noteToOpen.sid === state.pair.a ? pairLabel('a') : pairLabel('b')} 那次记录的原始帧 #${noteToOpen.frame}`);
    p.addBtn.focus({ preventScroll: true });
  }
}

function pairLabel(side) {
  const s = state.align?.sessions[side === 'a' ? 0 : 1];
  return s ? `${s.date}「${s.title}」` : side.toUpperCase();
}

/* ---------------- 路由 ---------------- */
function compareHash(routeId, a, b, extra = '') {
  return `#/route/${enc(routeId)}/compare?a=${enc(a)}&b=${enc(b)}${extra}`;
}

function route() {
  // 目录页可能在长列表底部点了意见/动作，hash 切到对照时回到新视图顶部。
  window.scrollTo(0, 0);
  const h = location.hash || '#/';
  if (h === '#/' || h === '' || h === '#') {
    showView('catalog');
    renderNotesList();
    return;
  }
  const m = h.match(/^#\/route\/([^/?]+)\/compare(?:\?([^#]*))?$/);
  if (!m || !catalog) return;
  const routeId = decodeURIComponent(m[1]);
  const q = new URLSearchParams(m[2] || '');
  const route = catalog.routes.find((r) => r.id === routeId);
  if (!route) { location.hash = '#/'; return; }
  const a = q.get('a') || route.sessions[0].id;
  const b = q.get('b') || route.sessions[1].id;
  openCompare(routeId, a, b, { moveId: q.get('move'), noteId: q.get('note') });
}
window.addEventListener('hashchange', route);

/* ---------------- 事件绑定 ---------------- */
$('#back-catalog').addEventListener('click', () => { location.hash = '#/'; });

pairA.addEventListener('change', () => {
  if (pairA.value === pairB.value) { toast('请选择两次不同的试做记录'); pairA.value = state.pair.a; return; }
  location.hash = compareHash(state.routeId, pairA.value, pairB.value);
});
pairB.addEventListener('change', () => {
  if (pairB.value === pairA.value) { toast('请选择两次不同的试做记录'); pairB.value = state.pair.b; return; }
  location.hash = compareHash(state.routeId, pairA.value, pairB.value);
});
$('#swap-pair').addEventListener('click', () => {
  location.hash = compareHash(state.routeId, pairB.value, pairA.value);
});

scrubber.addEventListener('input', () => {
  if (state.alignPending) return;
  state.step = Number(scrubber.value);
  renderStep();
  persistLastSoon(pairKey(state.routeId, state.pair.a, state.pair.b), state.step);
});
$('#step-prev').addEventListener('click', () => setStep(state.step - 1));
$('#step-next').addEventListener('click', () => setStep(state.step + 1));

document.addEventListener('keydown', (e) => {
  if (state.view !== 'compare') return;
  const tag = (document.activeElement?.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); setStep(state.step - 1); }
  if (e.key === 'ArrowRight') { e.preventDefault(); setStep(state.step + 1); }
});

/* 目录页事件委托：进入对照 / 点动作 / 意见跳转与删除 */
$('#route-cards').addEventListener('click', (e) => {
  const enterBtn = e.target.closest('[data-enter]');
  if (enterBtn) {
    const routeId = enterBtn.dataset.enter;
    const { a, b } = catPair(routeId);
    if (!a || !b || a === b) { toast('请选择两次不同的试做记录'); return; }
    location.hash = compareHash(routeId, a, b);
    return;
  }
  const moveBtn = e.target.closest('[data-move]');
  if (moveBtn) {
    const routeId = moveBtn.dataset.route;
    const { a, b } = catPair(routeId);
    if (!a || !b || a === b) { toast('请选择两次不同的试做记录'); return; }
    location.hash = compareHash(routeId, a, b, `&move=${enc(moveBtn.dataset.move)}`);
  }
});

$('#notes-list').addEventListener('click', (e) => {
  const jump = e.target.closest('[data-jump-note]');
  if (jump) {
    const n = store.notes.find((x) => x.id === jump.dataset.jumpNote);
    if (n) location.hash = compareHash(n.routeId, n.pair.a, n.pair.b, `&note=${enc(n.id)}`);
    return;
  }
  const del = e.target.closest('[data-del-note]');
  if (del) {
    const id = del.dataset.delNote;
    store.notes = store.notes.filter((x) => x.id !== id);
    saveStoreNow();
    renderNotesList();
    panes.a.chipKey = ''; panes.b.chipKey = '';
    renderChips('a'); renderChips('b');
    toast('意见已删除');
  }
});

/* 面板内：写意见 / 保存 / 取消 / 删除 chip */
for (const side of ['a', 'b']) {
  const p = panes[side];
  p.addBtn.addEventListener('click', () => {
    p.editor.hidden = false;
    p.text.value = '';
    p.text.focus();
  });
  p.cancel.addEventListener('click', () => { p.editor.hidden = true; p.text.value = ''; });
  p.save.addEventListener('click', () => {
    const text = p.text.value.trim();
    if (!text) { toast('先写点内容再保存'); p.text.focus(); return; }
    const sid = state.pair[side];
    const f = p.img.dataset.frame ? Number(p.img.dataset.frame) : null;
    if (f == null) { toast('当前位置这一侧没有帧，不能写意见'); return; }
    const note = {
      id: `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`,
      routeId: state.routeId,
      sid,
      frame: f,
      text,
      ts: Date.now(),
      pair: { a: state.pair.a, b: state.pair.b },
    };
    store.notes.push(note);
    saveStoreNow();
    p.editor.hidden = true;
    p.text.value = '';
    p.chipKey = '';
    renderChips(side);
    renderNotesList();
    toast('意见已保存，重开后可定位到这一原始帧');
  });
  p.chips.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del-note]');
    if (!del) return;
    const id = del.dataset.delNote;
    store.notes = store.notes.filter((x) => x.id !== id);
    saveStoreNow();
    p.chipKey = '';
    renderChips(side);
    renderNotesList();
  });
}

/* 请求抽屉首次打开时补渲染 */
netDrawer.addEventListener('toggle', () => { if (netDrawer.open) renderNetLog(); });

/* ---------------- 自动化/核验钩子 ---------------- */
window.CR = {
  getState() {
    const snap = (side) => {
      const p = panes[side];
      return {
        sid: p.img.dataset.sid || state.pair[side],
        targetFrame: p.img.dataset.targetFrame == null || p.img.dataset.targetFrame === ''
          ? null : Number(p.img.dataset.targetFrame),
        shownFrame: p.img.dataset.frame ? Number(p.img.dataset.frame) : null,
        missing: !p.missing.hidden,
        reason: p.reason.textContent,
        readout: p.readout.textContent,
        seq: p.seq,
      };
    };
    const step = state.align ? state.align.steps[state.step] : null;
    return {
      hash: location.hash,
      view: state.view,
      routeId: state.routeId,
      pair: { ...state.pair },
      step: state.step,
      stepCount: state.align ? state.align.steps.length : 0,
      currentTitle: step ? step.title : null,
      currentFrames: step ? { ...(step.frames || {}) } : null,
      currentMissing: step ? { ...(step.missing || {}) } : null,
      panes: { a: snap('a'), b: snap('b') },
      notes: store.notes.slice(),
      net: netEntries.map((e) => ({
        side: e.side, sid: e.sid, frame: e.frame, kind: e.kind, ok: !!e.ok,
        wireBytes: e.wireBytes || null, ms: e.ms || null,
      })),
    };
  },
  goStep: (i) => setStep(i),
  steps: () => (state.align ? state.align.steps : []),
  align: () => state.align,
  frameURL,
};

/* ---------------- 启动 ---------------- */
(async function init() {
  try {
    catalog = await apiJSON('/api/catalog');
  } catch (err) {
    $('#route-cards').innerHTML =
      `<div class="loading-block">路线目录加载失败：${escapeHTML(err.message)}<br>请确认通过 <b>python3 server.py</b> 启动后访问本页。</div>`;
    return;
  }
  renderCatalog();
  route();
})();
