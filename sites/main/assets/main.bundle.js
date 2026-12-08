/*!
 * 江城规划展览馆 · 主站自有包 main.bundle.js
 * 首屏随主站加载（/assets/main.bundle.js，第一段网络）。
 * 职责：
 *   1. 主站导航交互；
 *   2. 楼层嵌入区的「接近才加载」调度（IntersectionObserver + rootMargin）；
 *   3. 等待期稳定占位、超时备选文字、单独重试；
 *   4. 接收楼层站 postMessage 实测高度并精确更新外页；
 *   5. 旧消息序号防护（晚到的旧楼层高度不覆盖当前楼层）；
 *   6. 内置位移/CLS 采样，供真实 Chrome 录制核对。
 * 无任何外部依赖。
 */
(function () {
  'use strict';

  /* ---------------- 演示观测钩子（录制脚本读取） ---------------- */
  const DEMO = (window.__EMBED_DEMO__ = window.__EMBED_DEMO__ || {
    events: [],
    trace: [],
    clsEntries: [],
    cls: 0,
    state: {},
  });

  function emit(ev, data) {
    const rec = { t: Math.round(performance.now() * 100) / 100, ev: ev, data: data || null };
    DEMO.events.push(rec);
    // 保留控制台线索，Playwright 也会收集 console
    console.info('[main-bundle]', ev, data || '');
    return rec;
  }

  /* ---------------- 配置 ---------------- */
  const qs = new URLSearchParams(location.search);
  const MODE = qs.get('mode') === 'naive' ? 'naive' : 'stable';
  const TIMEOUT_MS = Math.max(500, Number(qs.get('embedTimeout')) || 7000);
  const ROOT_MARGIN = qs.get('rootMargin') || '600px 0px';

  // 两个本地站点的 origin：默认按当前主机名推导（127.0.0.1 / localhost 都可用）
  const FLOOR_ORIGIN =
    qs.get('floorOrigin') ||
    (location.hostname === 'localhost'
      ? 'http://localhost:8102'
      : `http://${location.hostname || '127.0.0.1'}:8102`);
  const MAIN_ORIGIN = location.origin;

  const slot = document.getElementById('floor-embed-slot');
  const guide = document.getElementById('floor-guide');
  const placeholder = document.getElementById('embedPlaceholder');
  const fallback = document.getElementById('embedFallback');
  const retryBtn = document.getElementById('embedRetry');
  const statusLine = document.getElementById('embedStatus');
  const afterFloor = document.getElementById('afterFloor');
  const originLabel = document.getElementById('mainOriginLabel');
  if (originLabel) originLabel.textContent = MAIN_ORIGIN;

  function reserveHeight() {
    const raw = getComputedStyle(slot).getPropertyValue('--floor-reserve').trim();
    const n = parseFloat(raw);
    return Number.isFinite(n) && n > 0 ? n : 560;
  }

  function setStatus(text, state) {
    statusLine.textContent = text;
    if (state) statusLine.dataset.state = state;
  }

  DEMO.state = {
    mode: MODE,
    mainOrigin: MAIN_ORIGIN,
    floorOrigin: FLOOR_ORIGIN,
    timeoutMs: TIMEOUT_MS,
    rootMargin: ROOT_MARGIN,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    phase: 'idle', // idle | loading | ready | timeout | naive
    gen: 0,
    currentFloor: null,
    density: null,
    lastSeq: -1,
    appliedHeight: null,
    reserve: reserveHeight(),
    droppedStale: 0,
    timeoutCount: 0,
    retryCount: 0,
    loadStartT: null,
    readyT: null,
  };

  /* ---------------- 布局位移 + CLS 采样 ---------------- */
  if (afterFloor) {
    let lastY = null;
    let lastPush = 0;
    function frameSample() {
      const y = Math.round((afterFloor.getBoundingClientRect().top + window.scrollY) * 100) / 100;
      const now = performance.now();
      if (y !== lastY || now - lastPush > 250) {
        DEMO.trace.push({
          t: Math.round(now * 100) / 100,
          y: y,
          sy: Math.round(window.scrollY),
          slotH: slot ? Math.round(slot.getBoundingClientRect().height * 100) / 100 : null,
          frameH: currentFrameHeight(),
          phase: DEMO.state.phase,
        });
        lastY = y;
        lastPush = now;
      }
      requestAnimationFrame(frameSample);
    }
    requestAnimationFrame(frameSample);
  }

  try {
    const po = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.entryType !== 'layout-shift' || entry.hadRecentInput) continue;
        DEMO.cls += entry.value;
        DEMO.clsEntries.push({
          t: Math.round(entry.startTime * 100) / 100,
          value: Math.round(entry.value * 10000) / 10000,
          sources: (entry.sources || [])
            .map((s) => (s.node && (s.node.id ? '#' + s.node.id : s.node.className || s.node.tagName)) || '?')
            .slice(0, 4),
        });
      }
    });
    po.observe({ type: 'layout-shift', buffered: true });
  } catch (e) {
    emit('cls-observer-unavailable', { error: String(e) });
  }

  function currentFrameHeight() {
    const f = document.getElementById('floorFrame');
    return f ? Math.round(f.getBoundingClientRect().height * 100) / 100 : null;
  }

  /* ---------------- 主站导航（首屏包的自有交互） ---------------- */
  const navToggle = document.getElementById('navToggle');
  const header = document.getElementById('siteHeader');
  if (navToggle && header) {
    navToggle.addEventListener('click', () => {
      const open = header.classList.toggle('nav-open');
      navToggle.setAttribute('aria-expanded', String(open));
    });
    document.querySelectorAll('#siteNav a').forEach((a) =>
      a.addEventListener('click', () => {
        header.classList.remove('nav-open');
        navToggle.setAttribute('aria-expanded', 'false');
      }),
    );
  }

  /* ============================================================
     模式一：stable（默认，要求的方案）
     接近才加载 + 稳定占位 + 高度同步 + 序号防护 + 超时备选 + 重试
     ============================================================ */
  let frame = null;
  let timeoutTimer = null;
  let loadGen = 0;

  function clearTimeoutTimer() {
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  }

  function removeFrame() {
    if (frame) {
      frame.remove();
      frame = null;
    }
  }

  function enterLoading(reason) {
    const gen = ++loadGen;
    DEMO.state.gen = gen;
    DEMO.state.phase = 'loading';
    DEMO.state.lastSeq = -1; // 新一轮嵌入会话，序号重新计数
    DEMO.state.currentFloor = null;
    DEMO.state.density = null;
    DEMO.state.appliedHeight = null;
    DEMO.state.reserve = reserveHeight();
    DEMO.state.loadStartT = performance.now();
    DEMO.state.readyT = null;
    if (reason === 'retry') DEMO.state.retryCount += 1;

    clearTimeoutTimer();
    removeFrame();

    placeholder.hidden = false;
    fallback.hidden = true;
    slot.classList.add('is-loading');
    slot.setAttribute('aria-busy', 'true');
    setStatus(
      reason === 'retry'
        ? '正在单独重试楼层区：重新连接楼层导览站…'
        : '已接近楼层区：正在加载嵌入入口（floor.html + 入口包）…',
      'loading',
    );

    // 先放一个与预留高度一致的 iframe，加载期绝对覆盖在骨架占位之上
    const f = document.createElement('iframe');
    f.id = 'floorFrame';
    f.className = 'floor-frame';
    f.title = '展馆楼层导览（来源：楼层导览站 8102）';
    f.setAttribute('loading', 'eager');
    f.setAttribute('scrolling', 'no'); // 嵌入态滚动由外页高度同步接管，避免滚动条宽度抖动
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.style.height = DEMO.state.reserve + 'px';
    f.addEventListener('load', () => emit('iframe-load-event', { gen: gen }));

    const src =
      FLOOR_ORIGIN +
      '/floor.html?embed=1&parentOrigin=' +
      encodeURIComponent(MAIN_ORIGIN) +
      '&session=' +
      gen +
      '&t=' +
      Date.now();
    emit('load-start', {
      reason: reason,
      gen: gen,
      floorOrigin: FLOOR_ORIGIN,
      src: src,
      reserve: DEMO.state.reserve,
      timeoutMs: TIMEOUT_MS,
    });
    f.src = src; // 先定 src 再入文档，避免无 src 的 about:blank 触发一次假 load
    slot.appendChild(f);
    frame = f;

    // 总超时：到点仍未收到首个有效高度 → 主站备选文字
    timeoutTimer = setTimeout(() => onTimeout(gen), TIMEOUT_MS);
  }

  function onTimeout(gen) {
    if (gen !== loadGen) return; // 已有更新的一轮加载
    if (DEMO.state.phase === 'ready') return;
    clearTimeoutTimer();
    DEMO.state.phase = 'timeout';
    DEMO.state.timeoutCount += 1;
    DEMO.state.loadEndT = performance.now();
    emit('embed-timeout', {
      gen: gen,
      elapsedMs: Math.round(performance.now() - DEMO.state.loadStartT),
      timeoutMs: TIMEOUT_MS,
    });

    // 移除仍在慢速加载的 iframe（同时中止其网络请求），切换为主站备选
    removeFrame();
    slot.classList.remove('is-loading');
    slot.setAttribute('aria-busy', 'false');
    placeholder.hidden = true;
    fallback.hidden = false;
    setStatus('楼层导览接入超时：已显示主站备选文字，可点击「重试加载楼层区」单独恢复。', 'timeout');
    if (retryBtn) {
      retryBtn.focus({ preventScroll: true });
    }
  }

  function applyHeight(msg, origin) {
    if (origin !== FLOOR_ORIGIN) {
      emit('message-bad-origin', { origin: origin, expected: FLOOR_ORIGIN });
      return;
    }
    if (!frame || frame.dataset.dead === '1') return;
    const gen = loadGen;

    if (typeof msg.height !== 'number' || !Number.isFinite(msg.height) || msg.height <= 0) {
      emit('message-bad-height', { msg: msg });
      return;
    }

    // 序号防护：嵌入站每次渲染递增 seq；晚到的旧楼层消息 seq 更小，按当前楼层为准丢弃
    if (Number.isFinite(msg.seq) && msg.seq < DEMO.state.lastSeq) {
      DEMO.state.droppedStale += 1;
      emit('stale-message-ignored', {
        floor: msg.floorId,
        density: msg.density,
        seq: msg.seq,
        lastSeq: DEMO.state.lastSeq,
        height: msg.height,
      });
      return;
    }
    if (Number.isFinite(msg.seq)) DEMO.state.lastSeq = Math.max(DEMO.state.lastSeq, msg.seq);

    const firstReady = DEMO.state.phase !== 'ready';
    const prevFloor = DEMO.state.currentFloor;
    DEMO.state.currentFloor = msg.floorId != null ? String(msg.floorId) : DEMO.state.currentFloor;
    DEMO.state.density = msg.density || DEMO.state.density;
    DEMO.state.appliedHeight = Math.round(msg.height);

    // 精确更新外页中 iframe 的高度（窄屏实测值也走同一条路径）
    frame.style.height = Math.round(msg.height) + 'px';

    if (firstReady) {
      clearTimeoutTimer();
      DEMO.state.phase = 'ready';
      DEMO.state.readyT = performance.now();
      frame.classList.add('is-ready');
      placeholder.hidden = true;
      slot.classList.remove('is-loading');
      slot.setAttribute('aria-busy', 'false');
      emit('embed-ready', {
        gen: gen,
        floor: DEMO.state.currentFloor,
        density: DEMO.state.density,
        height: DEMO.state.appliedHeight,
        seq: msg.seq,
        elapsedMs: Math.round(DEMO.state.readyT - DEMO.state.loadStartT),
      });
      setStatus(
        `楼层导览已接入 · 当前 ${floorLabel(DEMO.state.currentFloor)} · 实测内容高度 ${DEMO.state.appliedHeight}px，外页已同步。`,
        'ready',
      );
    } else {
      emit('height-update', {
        floor: DEMO.state.currentFloor,
        prevFloor: prevFloor,
        density: DEMO.state.density,
        height: DEMO.state.appliedHeight,
        seq: msg.seq,
        reason: msg.reason || null,
      });
      setStatus(
        `楼层导览已接入 · 当前 ${floorLabel(DEMO.state.currentFloor)}（${densityLabel(DEMO.state.density)}）· 高度 ${DEMO.state.appliedHeight}px`,
        'ready',
      );
    }
  }

  function floorLabel(id) {
    return { '1': '1F 一层', '2': '2F 二层', '3': '3F 三层' }[String(id)] || String(id || '?');
  }
  function densityLabel(d) {
    return d === 'comfortable' ? '舒展高度' : d === 'compact' ? '紧凑高度' : '未知密度';
  }

  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== 'floor-embed') return;
    if (data.kind === 'floor:height') applyHeight(data, event.origin);
    else if (data.kind === 'floor:hello') emit('embed-hello', { origin: event.origin, state: data.state || null });
  });

  if (MODE === 'stable') {
    if (retryBtn) retryBtn.addEventListener('click', () => enterLoading('retry'));

    // 接近调度：元素进入视口外 600px 扩展区时才创建 iframe
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              io.disconnect();
              if (DEMO.state.phase === 'idle') {
                emit('approach-trigger', { intersectionRatio: entry.intersectionRatio, rootMargin: ROOT_MARGIN });
                enterLoading('approach');
              }
            }
          }
        },
        { rootMargin: ROOT_MARGIN, threshold: 0 },
      );
      io.observe(guide);
      emit('observer-armed', { rootMargin: ROOT_MARGIN });
    } else {
      // 极旧浏览器兜底：滚动到附近直接加载
      emit('io-unavailable-fallback');
      enterLoading('immediate');
    }
  } else {
    /* ============================================================
       对照模式 naive：复刻“旧实现”的问题
       页面加载即创建 iframe、初始仅 160px、无稳定占位、无超时、
       收到高度直接设置且不做旧消息防护 —— 慢启动完成时会猛挤后面的区块。
       仅通过 ?mode=naive 访问，不影响默认方案。
       ============================================================ */
    DEMO.state.phase = 'naive';
    slot.classList.add('mode-naive');
    slot.innerHTML =
      '<p class="naive-banner">对照模式（?mode=naive）：即时创建 iframe、无稳定占位 / 无超时 / 无旧消息防护，用于复现慢启动把下方区块挤走的问题。</p>';
    const f = document.createElement('iframe');
    f.id = 'floorFrame';
    f.className = 'floor-frame';
    f.title = '楼层导览（naive 对照）';
    f.setAttribute('scrolling', 'no');
    f.style.height = '160px';
    slot.appendChild(f);
    frame = f;
    const src =
      FLOOR_ORIGIN +
      '/floor.html?embed=1&parentOrigin=' +
      encodeURIComponent(MAIN_ORIGIN) +
      '&mode=naive&t=' +
      Date.now();
    emit('naive-load-start', { src: src, initialHeight: 160 });
    f.src = src;

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (!data || data.source !== 'floor-embed' || data.kind !== 'floor:height') return;
      if (event.origin !== FLOOR_ORIGIN) return;
      if (typeof data.height !== 'number') return;
      DEMO.state.currentFloor = String(data.floorId);
      DEMO.state.density = data.density || null;
      DEMO.state.appliedHeight = Math.round(data.height);
      f.style.height = Math.round(data.height) + 'px';
      emit('naive-height-applied', { floor: data.floorId, height: data.height, seq: data.seq });
      setStatus(`naive 对照：直接把 iframe 高度设为 ${Math.round(data.height)}px（无占位补偿）。`, 'ready');
    });
    setStatus('naive 对照模式：嵌入随主站立即发起，初始高度 160px。', 'loading');
  }

  // 视口变化时记录（iframe 宽度变化会由嵌入站 ResizeObserver 回传新高度）
  let resizeT = 0;
  window.addEventListener('resize', () => {
    const now = performance.now();
    if (now - resizeT < 200) return;
    resizeT = now;
    DEMO.state.viewport = { w: window.innerWidth, h: window.innerHeight };
    emit('outer-resize', { w: window.innerWidth, h: window.innerHeight });
  });

  emit('main-bundle-ready', {
    mode: MODE,
    viewport: { w: window.innerWidth, h: window.innerHeight },
    reserve: DEMO.state.reserve,
    floorOrigin: FLOOR_ORIGIN,
  });
})();
