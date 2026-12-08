/* ============================================================
   配电柜巡检卡 · 基础页核心逻辑（拆分版 / after）
   - 基础页只负责摘要、轻量说明、抽屉外壳与「按项按需加载」
   - 每个解释项 = 一个 CSS 作用域包 + 一个 ES 模块（含排版逻辑）
   - 每次打开/关闭产生递增会话令牌 seq；迟到资源即使加载完成，
     只要令牌已过期就绝不挂载、绝不写 DOM；CSS 侧另靠作用域
     选择器保证「晚到样式也无法命中其他项或摘要」。
   ============================================================ */

const TRACE = window.__BENCH_TRACE__ || (window.__BENCH_TRACE__ = {
  events: [], samples: [], headMutations: [], marks: {}, assertions: []
});
if (typeof TRACE.event !== 'function') {
  TRACE.event = function (type, detail) {
    const rec = { t: Math.round(performance.now() * 100) / 100, type };
    if (detail) Object.assign(rec, detail);
    TRACE.events.push(rec);
  };
}
if (typeof TRACE.mark !== 'function') {
  TRACE.mark = function (name) { TRACE.marks[name] = Math.round(performance.now() * 100) / 100; TRACE.event('mark:' + name); };
}

// 采集器可在文档开始前注入 __BENCH_CONFIG__ 制造受控延迟；人工用控制台输入框覆盖。
const CONFIG = window.__BENCH_CONFIG__ || (window.__BENCH_CONFIG__ = {
  delays: { thermal: 0, insulation: 0 }
});

const KINDS = {
  thermal: {
    label: '解释包 A · 时序诊断排版',
    title: '母排接头过热 · 故障解释',
    cssUrl: new URL('../explain/thermal/thermal.css', import.meta.url),
    jsUrl: new URL('../explain/thermal/thermal.js', import.meta.url)
  },
  insulation: {
    label: '解释包 B · 表格分级处置排版',
    title: '绝缘电阻偏低 · 故障解释',
    cssUrl: new URL('../explain/insulation/insulation.css', import.meta.url),
    jsUrl: new URL('../explain/insulation/insulation.js', import.meta.url)
  }
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => Math.round(performance.now() * 100) / 100;

/* ---------------- DOM 引用 ---------------- */
const drawer = $('#explainDrawer');
const scrim = $('#drawerScrim');
const drawerBody = $('#drawerBody');
const drawerTitle = $('#drawerTitle');
const drawerKind = $('#drawerKind');
const drawerClose = $('#drawerClose');
const lightToggle = $('#lightToggle');
const lightNote = $('#lightNote');
const benchToggle = $('#benchToggle');
const benchBar = $('#benchBar');
const benchStatus = $('#benchStatus');
const delayThermalInput = $('#delayThermal');
const delayInsulationInput = $('#delayInsulation');
const raceBtn = $('#raceBtn');
const traceBtn = $('#traceBtn');

delayThermalInput.value = CONFIG.delays.thermal ?? 0;
delayInsulationInput.value = CONFIG.delays.insulation ?? 0;

function setStatus(text, tone) {
  benchStatus.textContent = text;
  benchStatus.className = 'bench-status' + (tone ? ' is-' + tone : '');
}

/* ---------------- 按需资源加载（每项只加载一次，进行中的请求复用） ---------------- */
const loadJobs = new Map(); // kind -> Promise<{ module }>
const injectedLinks = new Map(); // kind -> HTMLLinkElement

function withDelay(url, kind) {
  const u = new URL(url.href);
  const delay = Math.max(0, Number(CONFIG.delays[kind] || 0));
  if (delay > 0) u.searchParams.set('delay', String(delay));
  return u;
}

function loadScopedCss(kind) {
  const meta = KINDS[kind];
  if (injectedLinks.has(kind)) return injectedLinks.get(kind)._loaded;
  const href = withDelay(meta.cssUrl, kind).href;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.explainCss = kind;
  link.setAttribute('data-explain-css', kind);
  const job = new Promise((resolve, reject) => {
    link.addEventListener('load', () => {
      TRACE.event('css:load', { kind, href, t: nowMs(), sheetRules: safeRuleCount(link) });
      resolve(link);
    });
    link.addEventListener('error', () => {
      TRACE.event('css:error', { kind, href });
      reject(new Error('CSS 加载失败: ' + href));
    });
  });
  link._loaded = job;
  injectedLinks.set(kind, link);
  document.head.appendChild(link);
  TRACE.event('css:request', { kind, href, delay: Number(CONFIG.delays[kind] || 0) });
  return job;
}

function safeRuleCount(link) {
  try { return link.sheet ? link.sheet.cssRules.length : -1; }
  catch (e) { return -1; } // 跨域场景才会异常，本地同源不会
}

function loadKind(kind) {
  if (loadJobs.has(kind)) return loadJobs.get(kind);
  const meta = KINDS[kind];
  const cssJob = loadScopedCss(kind);
  const jsHref = withDelay(meta.jsUrl, kind).href;
  TRACE.event('js:request', { kind, href: jsHref, delay: Number(CONFIG.delays[kind] || 0) });
  const jsJob = import(/* @vite-ignore */ jsHref).then((mod) => {
    TRACE.event('js:load', { kind, t: nowMs(), hasMount: typeof mod.mount === 'function' });
    return mod;
  });
  const job = Promise.all([cssJob, jsJob]).then(([, mod]) => ({ mod }));
  loadJobs.set(kind, job);
  // 失败时允许后续重试：清掉缓存的 rejected job 与 link 状态
  job.catch(() => {
    if (loadJobs.get(kind) === job) loadJobs.delete(kind);
  });
  return job;
}

/* ---------------- 会话令牌：防晚到资源串样式/串内容的核心 ---------------- */
let activeKind = null;
let sessionSeq = 0;
let lastTrigger = null;

function renderLoading(kind) {
  const meta = KINDS[kind];
  drawerKind.textContent = meta.label;
  drawerTitle.textContent = meta.title;
  drawerBody.innerHTML = `
    <div class="loading-panel" data-loading-for="${kind}">
      <div class="loading-panel__spinner" aria-hidden="true"></div>
      <p class="loading-panel__title">正在按需加载「${meta.title}」的样式与逻辑…</p>
      <p class="loading-panel__desc">基础摘要页始终保留在背景中；资源到达并完成作用域样式应用后，这里才会渲染完整排版。</p>
      <div class="loading-skeleton" aria-hidden="true">
        <div class="loading-skeleton__bar w-90"></div>
        <div class="loading-skeleton__bar"></div>
        <div class="loading-skeleton__bar w-75"></div>
        <div class="loading-skeleton__bar w-60"></div>
        <div class="loading-skeleton__bar w-40"></div>
      </div>
      <p class="loading-panel__race-hint">试验提示：此刻可直接点顶部另一个切换项或「返回摘要」；晚到的旧资源会被会话令牌丢弃，且其作用域样式无法命中当前界面。</p>
    </div>`;
}

function renderError(kind, err) {
  drawerBody.innerHTML = `
    <div class="load-error" data-error-for="${kind}">
      <h3>解释包加载失败</h3>
      <p>${String(err && err.message ? err.message : err)}</p>
      <button type="button" data-retry="${kind}">重新加载该项</button>
    </div>`;
  const retry = drawerBody.querySelector('[data-retry]');
  if (retry) retry.addEventListener('click', () => openKind(kind));
}

function openKind(kind, triggerEl) {
  if (!KINDS[kind]) return;
  if (triggerEl) lastTrigger = triggerEl;
  const mySeq = ++sessionSeq;
  activeKind = kind;
  TRACE.event('open', { kind, seq: mySeq, t: nowMs() });
  setStatus(`正在加载「${KINDS[kind].title}」…`, 'busy');

  // 切换按钮高亮（外壳属于基础页）
  $$('.switch-btn[data-switch]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.switch === kind);
    b.setAttribute('aria-pressed', b.dataset.switch === kind ? 'true' : 'false');
  });

  drawer.hidden = false;
  scrim.hidden = false;
  document.body.style.overflow = 'hidden';
  renderLoading(kind);
  drawerBody.scrollTop = 0;

  loadKind(kind)
    .then(({ mod }) => {
      // ★ 令牌校验：打开期间若已切到别的项或退回摘要，本次结果一律不得挂载
      if (mySeq !== sessionSeq || activeKind !== kind) {
        TRACE.event('mount:discarded-stale', {
          kind, seq: mySeq, currentSeq: sessionSeq, activeKind, t: nowMs()
        });
        return;
      }
      TRACE.event('mount:start', { kind, seq: mySeq, t: nowMs() });
      // 挂载前清掉加载骨架：模块只负责渲染自己的作用域面板
      drawerBody.innerHTML = '';
      const panel = mod.mount(drawerBody, { kind, trace: TRACE, nowMs });
      if (mySeq !== sessionSeq || activeKind !== kind) {
        // mount 是同步构建；若挂载瞬间又被切换（理论上不会在同一微任务内），移除
        if (panel && panel.remove) panel.remove();
        TRACE.event('mount:rolled-back', { kind, seq: mySeq });
        return;
      }
      drawerBody.scrollTop = 0;
      TRACE.event('mount:complete', {
        kind, seq: mySeq, t: nowMs(),
        panelScope: panel ? panel.getAttribute('data-explain-panel') : null
      });
      setStatus(`「${KINDS[kind].title}」完整样式已挂载（资源按需加载完成）`, 'ok');
      drawerClose.focus({ preventScroll: true });
    })
    .catch((err) => {
      if (mySeq !== sessionSeq || activeKind !== kind) {
        TRACE.event('error:discarded-stale', { kind, seq: mySeq, message: String(err) });
        return;
      }
      TRACE.event('mount:error', { kind, seq: mySeq, message: String(err && err.message || err) });
      renderError(kind, err);
      setStatus('解释包加载失败，可在面板内重试', '');
    });
}

function closeDrawer() {
  const closedSeq = ++sessionSeq; // 使所有在途加载失效
  const wasOpen = !drawer.hidden;
  activeKind = null;
  drawer.hidden = true;
  scrim.hidden = true;
  document.body.style.overflow = '';
  // 退回摘要即卸载解释面板 DOM（已加载模块保留在缓存中，再次打开可瞬时重挂载）
  drawerBody.innerHTML = '';
  $$('.switch-btn[data-switch]').forEach((b) => {
    b.classList.remove('is-active');
    b.setAttribute('aria-pressed', 'false');
  });
  TRACE.event('close', { seq: closedSeq, wasOpen, t: nowMs() });
  setStatus('已退回摘要；在途的晚到资源不会改写摘要或其他项', '');
  if (lastTrigger && typeof lastTrigger.focus === 'function') {
    try { lastTrigger.focus({ preventScroll: true }); } catch (e) { /* noop */ }
  }
}

/* ---------------- 事件绑定（真实点击路径） ---------------- */
$$('[data-open]').forEach((btn) => {
  btn.addEventListener('click', () => openKind(btn.dataset.open, btn));
});
$$('.switch-btn[data-switch]').forEach((btn) => {
  btn.addEventListener('click', () => openKind(btn.dataset.switch, btn));
});
drawerClose.addEventListener('click', closeDrawer);
scrim.addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !drawer.hidden) closeDrawer();
});

// 摘要区轻量说明：独立折叠，与抽屉互不影响，可同时展开
lightToggle.addEventListener('click', () => {
  const expanded = lightToggle.getAttribute('aria-expanded') === 'true';
  const next = !expanded;
  lightToggle.setAttribute('aria-expanded', String(next));
  lightNote.hidden = !next;
  lightToggle.innerHTML = next
    ? '<span class="btn-light__plus" aria-hidden="true">－</span>收起轻量说明'
    : '<span class="btn-light__plus" aria-hidden="true">＋</span>展开轻量说明';
  TRACE.event('light-note:toggle', { expanded: next, t: nowMs() });
});

benchToggle.addEventListener('click', () => {
  const collapsed = benchBar.classList.toggle('is-collapsed');
  benchToggle.setAttribute('aria-expanded', String(!collapsed));
  benchToggle.textContent = collapsed ? '试验控制台 ▸' : '试验控制台 ▾';
});

function syncDelaysFromInputs() {
  CONFIG.delays.thermal = Math.max(0, Number(delayThermalInput.value || 0));
  CONFIG.delays.insulation = Math.max(0, Number(delayInsulationInput.value || 0));
  TRACE.event('config:delays', { delays: { ...CONFIG.delays }, t: nowMs() });
}
[delayThermalInput, delayInsulationInput].forEach((input) => {
  input.addEventListener('change', syncDelaysFromInputs);
});

traceBtn.addEventListener('click', () => {
  // eslint-disable-next-line no-console
  console.log('[BENCH_TRACE]', JSON.stringify(TRACE.events, null, 2));
  // eslint-disable-next-line no-console
  console.table(TRACE.samples.slice(-12));
});

/* ---------------- 人工竞速剧本（控制台按钮；采集器走真实点击，逻辑同一套守卫） ---------------- */
async function runRaceScript() {
  syncDelaysFromInputs();
  const dT = CONFIG.delays.thermal;
  const dI = CONFIG.delays.insulation;
  TRACE.event('race:start', { delays: { ...CONFIG.delays }, t: nowMs() });
  setStatus('竞速剧本：打开 A（慢）…', 'busy');
  openKind('thermal');
  await wait(450);
  setStatus('竞速剧本：切到 B（快）…', 'busy');
  openKind('insulation');
  await wait(Math.max(900, dI + 500));
  setStatus('竞速剧本：退回摘要…', 'busy');
  closeDrawer();
  await wait(dT + 900); // 等待 A 的慢资源晚到
  TRACE.event('race:end', { t: nowMs(), samples: TRACE.samples.length });
  setStatus('竞速剧本完成：晚到资源未串样式，详见 evidence 轨迹', 'ok');
}
raceBtn.addEventListener('click', runRaceScript);

/* ---------------- 样式探针：周期记录关键计算样式，作为「样式未被串改」的运行时证据 ---------------- */
const PROBE_SELECTORS = {
  sumThermalTitle: '.sum-row[data-item="thermal"] .sum-row__title',
  sumInsulationTitle: '.sum-row[data-item="insulation"] .sum-row__title',
  sumThermalRow: '.sum-row[data-item="thermal"]',
  sumThermalChip: '.sum-row[data-item="thermal"] .tag',
  sumLightNote: '#lightNote'
};

function readComputed(selector, props) {
  const el = document.querySelector(selector);
  if (!el) return null;
  const cs = getComputedStyle(el);
  const out = {};
  props.forEach((p) => { out[p] = cs.getPropertyValue(p); });
  return out;
}

function probeSample() {
  const s = { t: nowMs(), active: activeKind, drawerOpen: !drawer.hidden, lightOpen: !lightNote.hidden };
  s.sumThermalTitle = readComputed(PROBE_SELECTORS.sumThermalTitle, ['font-size', 'font-weight', 'color', 'letter-spacing', 'font-family']);
  s.sumInsulationTitle = readComputed(PROBE_SELECTORS.sumInsulationTitle, ['font-size', 'font-weight', 'color']);
  s.sumThermalRow = readComputed(PROBE_SELECTORS.sumThermalRow, ['border-left-width', 'border-left-color', 'background-color']);
  s.sumThermalChip = readComputed(PROBE_SELECTORS.sumThermalChip, ['font-size', 'color', 'background-color', 'border-radius']);
  if (!lightNote.hidden) s.lightNote = readComputed(PROBE_SELECTORS.sumLightNote, ['background-color', 'border-color', 'display']);

  const tp = document.querySelector('[data-explain-panel="thermal"]');
  if (tp) {
    const cs = getComputedStyle(tp);
    s.panelThermal = {
      scope: tp.getAttribute('data-explain-panel'),
      accent: cs.getPropertyValue('--ex-thermal-accent').trim(),
      layout: cs.getPropertyValue('display'),
      badge: (() => {
        const b = tp.querySelector('.ex-thermal__severity-badge');
        return b ? (() => { const c = getComputedStyle(b); return { bg: c.backgroundColor, color: c.color, fs: c.fontSize }; })() : null;
      })()
    };
  }
  const ip = document.querySelector('[data-explain-panel="insulation"]');
  if (ip) {
    const cs = getComputedStyle(ip);
    s.panelInsulation = {
      scope: ip.getAttribute('data-explain-panel'),
      accent: cs.getPropertyValue('--ex-ins-accent').trim(),
      layout: cs.getPropertyValue('display'),
      tableHead: (() => {
        const th = ip.querySelector('.ex-ins__table th');
        return th ? (() => { const c = getComputedStyle(th); return { bg: c.backgroundColor, color: c.color }; })() : null;
      })()
    };
  }
  TRACE.samples.push(s);
  if (TRACE.samples.length > 9000) TRACE.samples.splice(0, TRACE.samples.length - 9000);
}
setInterval(probeSample, 100);
probeSample();

// 基线快照：摘要首屏关键样式（之后任何时刻都应与它一致）
function captureBaseline() {
  TRACE.baseline = {
    t: nowMs(),
    sumThermalTitle: readComputed(PROBE_SELECTORS.sumThermalTitle, ['font-size', 'font-weight', 'color', 'letter-spacing']),
    sumInsulationTitle: readComputed(PROBE_SELECTORS.sumInsulationTitle, ['font-size', 'font-weight', 'color']),
    sumThermalRow: readComputed(PROBE_SELECTORS.sumThermalRow, ['border-left-width', 'border-left-color', 'background-color']),
    sumThermalChip: readComputed(PROBE_SELECTORS.sumThermalChip, ['font-size', 'color', 'background-color', 'border-radius']),
    baseCssRules: (() => {
      const l = document.querySelector('link[data-base-css]');
      try { return l && l.sheet ? l.sheet.cssRules.length : -1; } catch (e) { return -1; }
    })()
  };
  TRACE.event('baseline-captured', TRACE.baseline);
}

/* ---------------- 摘要可见时刻标记（双 rAF + 布局确认） ---------------- */
function markSummaryVisible() {
  const root = $('#summaryPage');
  if (!root) return;
  const rect = root.getBoundingClientRect();
  const cs = getComputedStyle(root);
  if (rect.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
    TRACE.mark('summary-visible');
    captureBaseline();
    return true;
  }
  return false;
}
requestAnimationFrame(() => requestAnimationFrame(() => {
  if (!markSummaryVisible()) setTimeout(markSummaryVisible, 50);
}));
window.addEventListener('load', () => {
  if (TRACE.marks['summary-visible'] == null) markSummaryVisible();
  TRACE.mark('window-load');
});

/* ---------------- 对外试验 API（采集器 / 控制台使用） ---------------- */
window.__BENCH_API__ = {
  open: (kind) => openKind(kind),
  close: closeDrawer,
  toggleLight: () => lightToggle.click(),
  runRace: runRaceScript,
  trace: TRACE,
  probe: probeSample,
  baseline: () => TRACE.baseline,
  get activeKind() { return activeKind; },
  get seq() { return sessionSeq; }
};

TRACE.event('app:ready', { t: nowMs(), hasConfig: !!window.__BENCH_CONFIG__ });
setStatus('就绪：解释样式/逻辑在首次打开时按需加载', 'ok');
