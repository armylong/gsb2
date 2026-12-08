// 布局控制器：matchMedia 跨断点时，把两个区的单例 DOM 节点搬到对应容器，
// 不重新 import、不重新 mount、不丢筛选与滚动位置。
import { mountSizing } from './sizing.js';
import { store, setDrawerOpen, subscribe } from './store.js';
import { loadExamplesModule, retryExamplesModule } from './examples-loader.js';

const BREAKPOINT = '(min-width: 760px)';
const mql = window.matchMedia(BREAKPOINT);

const els = {
  wideGrid: document.getElementById('wide-grid'),
  wideSizingSlot: document.getElementById('wide-sizing-slot'),
  wideExamplesSlot: document.getElementById('wide-examples-slot'),
  narrowSizingSlot: document.getElementById('narrow-sizing-slot'),
  narrowExamplesSlot: document.getElementById('narrow-examples-slot'),
  openBtn: document.getElementById('open-examples'),
  drawer: document.getElementById('drawer'),
  closeBtn: document.getElementById('close-drawer'),
  backdrop: document.getElementById('drawer-backdrop'),
  status: document.getElementById('load-status'),
};

let examplesNode = null;
let mountPromise = null; // 单飞：在途 import 期间跨断点也只会有一次 mount
let savedScroll = 0;
let restorePending = false; // 恢复帧在途时，忽略滚动事件，避免把恢复值回灌成噪声

function scrollEl() {
  return examplesNode?.querySelector('.panel-scroll') ?? null;
}

// 用户滚动时持续记录；这是唯一权威的滚动位置来源，
// 不依赖"搬移瞬间采样"——那时节点可能已被浏览器钳到 0。
function onUserScroll() {
  if (restorePending) return;
  const sc = scrollEl();
  if (sc) savedScroll = sc.scrollTop;
}

// reparent 后新容器的布局要到下一帧才结算，立即写 scrollTop 会被钳回 0。
// 快速连续跨断点时合并为一次恢复。
function restoreScroll() {
  if (restorePending || !scrollEl()) return;
  restorePending = true;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const sc = scrollEl();
    if (sc) sc.scrollTop = savedScroll;
    restorePending = false;
  }));
}

function setStatus(text, kind = '') {
  els.status.textContent = text;
  els.status.className = kind ? `load-status is-${kind}` : 'load-status';
}

function syncDrawerUI() {
  const open = store.drawerOpen;
  els.drawer.classList.toggle('is-open', open);
  els.backdrop.classList.toggle('is-open', open);
  document.body.classList.toggle('drawer-lock', open);
  if (open) restoreScroll();
}

function renderError(host, message) {
  host.innerHTML = `
    <div class="error-box" role="alert">
      <p><strong>例图模块未能加载</strong></p>
      <p class="error-detail">${message}</p>
      <button class="retry-btn" type="button">重试加载</button>
    </div>`;
  host.querySelector('.retry-btn').addEventListener('click', () => retryInto(host));
}

async function retryInto(host) {
  host.innerHTML = '<p class="loading-hint">正在重试…</p>';
  try {
    const mod = await retryExamplesModule();
    host.innerHTML = '';
    examplesNode = await mod.mountExamples(host);
    scrollEl()?.addEventListener('scroll', onUserScroll, { passive: true });
    mountPromise = null;
    setStatus('例图已就绪（重试成功）', 'ok');
  } catch (e2) {
    setStatus(`重试仍失败：${e2.message}`, 'error');
    renderError(host, e2.message);
  }
}

// 单飞挂载：无论在途期间布局切换多少次，mountExamples 只执行一次
function ensureExamplesIn(host) {
  if (examplesNode) {
    if (examplesNode.parentElement !== host) {
      host.appendChild(examplesNode); // 同一节点搬槽，实例与内部状态不重建
      restoreScroll();
    }
    return Promise.resolve(examplesNode);
  }
  if (mountPromise) return mountPromise;
  mountPromise = (async () => {
    try {
      setStatus('例图模块加载中…');
      const mod = await loadExamplesModule();
      // await 期间布局可能已切换：以当前布局真正需要的宿主为准
      const target = currentExamplesHost();
      target.innerHTML = '';
      examplesNode = await mod.mountExamples(target);
      scrollEl()?.addEventListener('scroll', onUserScroll, { passive: true });
      mountPromise = null;
      setStatus('例图已就绪', 'ok');
      return examplesNode;
    } catch (err) {
      mountPromise = null;
      setStatus(`例图模块加载失败：${err.message}`, 'error');
      renderError(host, err.message);
      throw err;
    }
  })();
  return mountPromise;
}

function currentExamplesHost() {
  return mql.matches ? els.wideExamplesSlot : els.narrowExamplesSlot;
}

async function applyLayout() {
  const wide = mql.matches;
  document.body.classList.toggle('layout-wide', wide);
  document.body.classList.toggle('layout-narrow', !wide);

  mountSizing(wide ? els.wideSizingSlot : els.narrowSizingSlot);

  if (wide) {
    setDrawerOpen(false);
    // 已打开过（节点存在）就搬到网格；否则按宽屏策略自动加载
    await ensureExamplesIn(els.wideExamplesSlot);
    restoreScroll();
  } else if (store.drawerOpen || examplesNode || mountPromise) {
    // 窄屏：只有已经加载过/加载中/抽屉打开时才占用抽屉插槽，绝不预取
    await ensureExamplesIn(els.narrowExamplesSlot);
  }
  syncDrawerUI();
}

els.openBtn.addEventListener('click', async () => {
  setDrawerOpen(true);
  await ensureExamplesIn(els.narrowExamplesSlot);
  syncDrawerUI();
});
els.closeBtn.addEventListener('click', () => {
  setDrawerOpen(false);
  syncDrawerUI();
});
els.backdrop.addEventListener('click', () => els.closeBtn.click());
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && store.drawerOpen) els.closeBtn.click();
});

subscribe((evt) => {
  if (evt.type === 'drawer') syncDrawerUI();
});

mql.addEventListener('change', applyLayout);
applyLayout();

// 测试钩子：供 Chrome 自动化脚本断言真实运行状态
window.__demo = {
  mql,
  store,
  getExamplesNode: () => examplesNode,
  // 测试诊断钩子
  _debug: () => ({ savedScroll, restorePending, scrollTop: scrollEl()?.scrollTop ?? null, parent: examplesNode?.parentElement?.id ?? null }),
  setStatus,
};
