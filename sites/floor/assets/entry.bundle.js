/*!
 * 楼层导览站 · 嵌入入口包 entry.bundle.js（站点 B :8102）
 * 随 floor.html 在「嵌入入口」阶段加载（第二段网络）。
 * 职责：
 *   1. 渲染可切换的楼层标签与紧凑/舒展两种内容高度；
 *   2. 首次进入加载首层详情；切换楼层时才请求 /api/floor/:id（第三段网络）；
 *   3. 用 loadToken 丢弃晚到的旧楼层响应（旧消息不覆盖当前楼层）；
 *   4. ResizeObserver + rAF 实测内容高度，postMessage 回传外页；
 *   5. 独立访问时同样可用（不依赖 parent）。
 * 无外部依赖。
 */
(function () {
  'use strict';

  const FLOORS = [
    { id: '1', code: '1F', short: '一层', name: '一层 · 序厅/特展' },
    { id: '2', code: '2F', short: '二层', name: '二层 · 规划展厅' },
    { id: '3', code: '3F', short: '三层', name: '三层 · 未来/影院' },
  ];

  const params = new URLSearchParams(location.search);
  const EMBEDDED = params.get('embed') === '1' || window.parent !== window;
  if (EMBEDDED) document.documentElement.classList.add('is-embedded');
  const PARENT_ORIGIN =
    params.get('parentOrigin') ||
    (document.referrer ? (() => { try { return new URL(document.referrer).origin; } catch { return null; } })() : null);

  const FLOOR_DEMO = (window.__FLOOR_DEMO__ = { events: [], samples: [], state: {} });
  function emit(ev, data) {
    const rec = { t: Math.round(performance.now() * 100) / 100, ev: ev, data: data || null };
    FLOOR_DEMO.events.push(rec);
    console.info('[floor-embed]', ev, data || '');
  }

  const ICONS = {
    gate: '<path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/>',
    photo: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5L5 19"/>',
    frame: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m4 18 5-4 4 3 3-2 4 3"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    map: '<path d="m9 4 6 2 6-2v16l-6 2-6-2-6 2V6l6-2Z"/><path d="M9 4v16M15 6v16"/>',
    rail: '<rect x="5" y="3" width="14" height="14" rx="4"/><path d="M5 11h14"/><path d="m8 17-2 4M16 17l2 4M9 21h6"/>',
    chart: '<path d="M4 20V4"/><path d="M4 20h16"/><path d="M8 16v-5M12 16V8M16 16v-8"/>',
    cube: '<path d="M12 2 3 7v10l9 5 9-5V7l-9-5Z"/><path d="m3 7 9 5 9-5M12 12v10"/>',
    vr: '<rect x="2" y="8" width="20" height="10" rx="3"/><circle cx="8.5" cy="13" r="1.6"/><circle cx="15.5" cy="13" r="1.6"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><path d="m6 6 2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18"/>',
    film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
    view: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    bag: '<path d="M6 8h12l-1 12H7L6 8Z"/><path d="M9 8a3 3 0 0 1 6 0"/>',
  };
  function iconSvg(key) {
    const inner = ICONS[key] || ICONS.info;
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const tabsEl = document.getElementById('floorTabs');
  const detailEl = document.getElementById('floorDetail');
  const readoutEl = document.getElementById('heightReadout');
  const densityBtns = document.querySelectorAll('[data-density-set]');

  const state = {
    floorId: '1',
    density: 'compact',
    seq: 0,            // 每次成功渲染并上报递增（外页据此丢弃晚到旧消息）
    token: 0,          // 每次切换楼层递增；过期响应直接丢弃
    lastHeight: null,
    reports: 0,
    contentReady: false, // 仅在真实楼层内容（或错误态）渲染后才允许上报高度
  };
  FLOOR_DEMO.state = state;

  /* ---------------- 密度（两种内容高度） ---------------- */
  function applyDensity(density, persist) {
    state.density = density === 'comfortable' ? 'comfortable' : 'compact';
    document.body.dataset.density = state.density;
    densityBtns.forEach((b) => {
      const active = b.dataset.densitySet === state.density;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (persist) {
      try { localStorage.setItem('floor-density', state.density); } catch (_) {}
    }
    emit('density-change', { density: state.density });
    scheduleReport('density-toggle');
  }
  let savedDensity = 'compact';
  try { savedDensity = localStorage.getItem('floor-density') || 'compact'; } catch (_) {}
  densityBtns.forEach((b) => b.addEventListener('click', () => applyDensity(b.dataset.densitySet, true)));

  /* ---------------- 楼层标签 ---------------- */
  function renderTabs() {
    tabsEl.innerHTML = FLOORS.map(
      (f) => `
      <button type="button" class="floor-tab" role="tab" id="tab-${f.id}"
              aria-selected="${f.id === state.floorId}" aria-controls="floorDetail"
              data-floor="${f.id}" title="${esc(f.name)}">
        <span class="tab-code">${f.code}</span>
        <span class="tab-name">${esc(f.short || f.name)}</span>
      </button>`,
    ).join('');
    tabsEl.querySelectorAll('.floor-tab').forEach((btn) => {
      btn.addEventListener('click', () => loadFloor(btn.dataset.floor, { reason: 'tab-click' }));
    });
  }
  function syncTabSelection() {
    tabsEl.querySelectorAll('.floor-tab').forEach((btn) => {
      btn.setAttribute('aria-selected', String(btn.dataset.floor === state.floorId));
    });
  }

  /* ---------------- 高度实测与回传 ----------------
   * 关键：只能测量「内容包裹元素」#floorPage 的布局高度。
   * 不能用 documentElement.scrollHeight 取 max —— 根元素 scrollHeight 不会小于
   * iframe 当前视口高度，而外页又按上报值回写 iframe 高度，会形成反馈死锁：
   * 从舒展/高楼层切回紧凑/矮楼层时，内容虽然变短，上报高度却被旧视口托住、无法缩回。
   */
  function measureHeight() {
    const page = document.getElementById('floorPage');
    if (page) {
      const h = page.getBoundingClientRect().height;
      if (h > 0) return Math.round(h);
    }
    return Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement.scrollHeight || 0);
  }

  let reportQueued = false;
  function scheduleReport(reason) {
    if (reportQueued) return;
    reportQueued = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        reportQueued = false;
        reportHeight(reason);
      });
    });
  }

  function reportHeight(reason) {
    // 骨架/加载阶段不上报：外页的稳定占位负责这段时间的高度，
    // 外页应在收到首个「真实内容高度」后才揭示 iframe。
    if (!state.contentReady) return;
    const h = Math.round(measureHeight());
    state.lastHeight = h;
    state.seq += 1;
    state.reports += 1;
    if (readoutEl) readoutEl.textContent = `实测高度：${h} px · ${state.floorId}F · ${state.density}`;
    FLOOR_DEMO.samples.push({ t: Math.round(performance.now() * 100) / 100, h: h, floor: state.floorId, density: state.density, seq: state.seq, reason: reason });
    emit('height-report', { height: h, floor: state.floorId, density: state.density, seq: state.seq, reason: reason });

    if (EMBEDDED && PARENT_ORIGIN && window.parent !== window) {
      try {
        window.parent.postMessage(
          {
            source: 'floor-embed',
            kind: 'floor:height',
            ready: true,
            floorId: state.floorId,
            density: state.density,
            seq: state.seq,
            height: h,
            reason: reason,
            t: performance.now(),
          },
          PARENT_ORIGIN,
        );
      } catch (e) {
        emit('postmessage-error', { error: String(e) });
      }
    }
  }

  // 内容尺寸变化（密度切换、窗口/iframe 宽度变化导致重排）自动补报
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(() => scheduleReport('resize-observer'));
    ro.observe(detailEl);
    ro.observe(document.getElementById('floorPage'));
  }
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    // iframe 高度被外页回写也会触发 resize，但那是高度方向的外部驱动，
    // 内容高度不变；只有宽度变化才可能改变换行与实测高度。
    if (window.innerWidth !== lastWidth) {
      lastWidth = window.innerWidth;
      scheduleReport('window-resize-width');
    }
  });

  // 接收外页指令（预留：外页也可驱动切换；录制主要走真实标签点击）
  window.addEventListener('message', (event) => {
    if (PARENT_ORIGIN && event.origin !== PARENT_ORIGIN) return;
    const d = event.data;
    if (!d || d.source !== 'outer-main') return;
    if (d.kind === 'outer:select-floor' && FLOORS.some((f) => f.id === String(d.floorId))) {
      loadFloor(String(d.floorId), { reason: 'outer-message' });
    }
    if (d.kind === 'outer:set-density') applyDensity(d.density, false);
    if (d.kind === 'outer:ping') {
      window.parent.postMessage({ source: 'floor-embed', kind: 'floor:hello', state: { ...state } }, PARENT_ORIGIN || '*');
    }
  });

  /* ---------------- 楼层详情渲染 ---------------- */
  function skeletonHTML() {
    return `
      <div class="floor-skeleton" aria-hidden="true">
        <div class="fs-hero"><div class="fs-bar w40"></div><div class="fs-bar w70"></div><div class="fs-bar w90"></div></div>
        <div class="fs-grid">
          <div class="fs-card"><div class="fs-bar w60"></div><div class="fs-bar"></div><div class="fs-bar w80"></div></div>
          <div class="fs-card"><div class="fs-bar w50"></div><div class="fs-bar w90"></div><div class="fs-bar"></div></div>
          <div class="fs-card"><div class="fs-bar w70"></div><div class="fs-bar"></div><div class="fs-bar w65"></div></div>
        </div>
      </div>`;
  }

  function planSVG(plan) {
    const cells = (plan || [])
      .map(
        (c) =>
          `<rect class="plan-cell tone-${esc(c.tone)}" x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}"></rect>` +
          `<text x="${c.x + c.w / 2}" y="${c.y + c.h / 2}">${esc(c.label)}</text>`,
      )
      .join('');
    return `<svg class="floor-plan" viewBox="0 0 600 200" role="img" aria-label="楼层平面示意图">${cells}</svg>`;
  }

  function renderFloor(data) {
    const zones = (data.zones || [])
      .map(
        (z) => `
        <article class="zone-card">
          <span class="zone-icon">${iconSvg(z.icon)}</span>
          <h3 class="zone-name">${esc(z.name)}</h3>
          <p class="zone-text">${esc(z.text)}</p>
          <div class="zone-tags">${(z.tags || []).map((t) => `<span class="zone-tag">${esc(t)}</span>`).join('')}</div>
        </article>`,
      )
      .join('');

    const paragraphs = (data.paragraphs || []).map((p) => `<p>${esc(p)}</p>`).join('');
    const route = (data.route || []).map((r) => `<li>${esc(r)}</li>`).join('');
    const facilities = (data.facilities || []).map((f) => `<span class="facility-chip">${esc(f)}</span>`).join('');
    const fact = (k, v) => `<span class="floor-fact">${esc(k)}：${esc(v)}</span>`;

    detailEl.innerHTML = `
      <article class="floor-hero">
        <div class="floor-badge">${esc(data.tab || data.id + 'F')}</div>
        <div class="floor-hero-body">
          <p class="floor-theme">${esc(data.theme || '')}</p>
          <h2 class="floor-title">${esc(data.name || '')} · ${esc((data.theme || '').split(' · ').pop() || '')}</h2>
          <p class="floor-summary">${esc(data.summary || '')}</p>
          <div class="floor-facts">
            ${fact('面积', data.area || '—')}
            ${fact('展项', data.exhibits ?? '—')}
            ${fact('建议停留', data.suggestMinutes ? data.suggestMinutes + ' 分钟' : '—')}
          </div>
        </div>
      </article>

      <section class="floor-paragraphs" aria-label="楼层介绍">${paragraphs}</section>

      <section class="floor-plan-card" aria-label="楼层平面示意">
        <h3 class="block-title">楼层平面示意</h3>
        ${planSVG(data.plan)}
        <p class="plan-caption">示意图为演示用数据驱动图形，坐标来自 /api/floor/${esc(data.id)} 返回的 plan 字段。</p>
      </section>

      <section class="floor-zones" aria-label="本层区域">
        <div class="zones-head">
          <h2>本层看点与区域</h2>
          <span>共 ${(data.zones || []).length} 个区域</span>
        </div>
        <div class="zone-grid">${zones}</div>
      </section>

      <section class="density-extra" aria-label="推荐动线与服务">
        <div class="route-card">
          <h3 class="block-title">推荐参观动线</h3>
          <ol class="route-list">${route}</ol>
        </div>
        <div class="facility-card">
          <h3 class="block-title">本层服务设施</h3>
          <div class="facility-chips">${facilities}</div>
        </div>
      </section>
    `;
  }

  function renderError(id, err) {
    detailEl.innerHTML = `
      <div class="floor-error" role="alert">
        <strong>楼层 ${esc(id)} 详情加载失败</strong>
        <p>${esc(String(err && err.message ? err.message : err))}</p>
        <button type="button" id="floorRetryBtn">重试本楼层</button>
      </div>`;
    const btn = document.getElementById('floorRetryBtn');
    if (btn) btn.addEventListener('click', () => loadFloor(id, { reason: 'inner-retry' }));
  }

  /* ---------------- 按需加载楼层详情 + 竞态令牌 ---------------- */
  async function loadFloor(id, opts = {}) {
    id = String(id);
    if (!FLOORS.some((f) => f.id === id)) id = '1';
    const token = ++state.token;
    state.floorId = id;
    state.contentReady = false; // 进入骨架态，暂停高度上报
    syncTabSelection();
    detailEl.classList.add('is-loading');
    detailEl.innerHTML = skeletonHTML();
    emit('floor-request-start', { id: id, token: token, reason: opts.reason || 'switch' });

    const t0 = performance.now();
    try {
      const resp = await fetch(`/api/floor/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();
      const ms = Math.round(performance.now() - t0);

      // 关键：晚到的旧楼层响应，令牌已过期 → 不渲染、不上报高度（当前楼层为准）
      if (token !== state.token) {
        emit('stale-response-discarded', {
          id: id, token: token, currentToken: state.token, currentFloor: state.floorId, ms: ms,
        });
        return;
      }
      renderFloor(data);
      detailEl.classList.remove('is-loading');
      state.contentReady = true; // 真实内容就位，允许实测高度上报
      emit('floor-rendered', { id: id, ms: ms, zones: (data.zones || []).length });
      scheduleReport('floor-render');
    } catch (err) {
      if (token !== state.token) {
        emit('stale-response-error-discarded', { id: id, token: token, currentToken: state.token });
        return;
      }
      emit('floor-request-error', { id: id, error: String(err && err.message ? err.message : err) });
      renderError(id, err);
      state.contentReady = true; // 错误态也是可用内容（含重试按钮），上报其高度
      scheduleReport('floor-error');
    }
  }

  /* ---------------- 启动：渲染入口标签 + 首层详情 ---------------- */
  renderTabs();
  applyDensity(savedDensity, false);
  emit('entry-bundle-ready', { embedded: EMBEDDED, parentOrigin: PARENT_ORIGIN, density: state.density, href: location.href });
  loadFloor('1', { reason: 'initial' });
})();
