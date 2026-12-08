// 例图注释区：完整懒加载模块。只有用户在窄屏点开抽屉、或窗口进入宽屏时，
// 才由 examples-loader.js 动态 import 本文件，进而 fetch 数据、加载图片。
import { store, subscribe } from './store.js';

let root = null;
let annotations = null;
let loadError = null;
let initPromise = null; // 单飞：并发 mount（在途跨断点）只允许一次初始化
let hasRenderedOnce = false;
let forceEager = false;

async function fetchAnnotations() {
  performance.mark('examples:fetch-start');
  const res = await fetch(new URL('../data/annotations.json', import.meta.url));
  if (!res.ok) throw new Error(`annotations.json HTTP ${res.status}`);
  const data = await res.json();
  performance.mark('examples:fetch-end');
  performance.measure('examples:annotations-fetch', 'examples:fetch-start', 'examples:fetch-end');
  return data;
}

function cardHtml(item) {
  const markers = item.markers
    .map((m) => `<span class="marker" style="left:${m.x}px;top:${m.y}px"><span class="marker-tag">${m.text}</span></span>`)
    .join('');
  // 首次渲染后再重渲染（筛选/搬槽）一律 eager：
  // 资源已在浏览器缓存里，eager 不会产生新请求；lazy 反而会在 reparent 时重复触发加载。
  // forceEager 供旧模式对照页使用：静态全量启动时图片也立即请求，完整暴露"先构建再隐藏"的开销。
  const loading = hasRenderedOnce || forceEager ? 'eager' : 'lazy';
  return `
    <article class="example-card" data-grade="${item.grade}">
      <div class="example-figure">
        <img loading="${loading}" decoding="async"
             src="${new URL('../images/' + item.image, import.meta.url).pathname}"
             alt="${item.grade} 级样品 ${item.id}，果径 ${item.diameter}mm" width="200" height="200">
        ${markers}
      </div>
      <div class="example-meta">
        <h3>${item.id} · ${item.grade}</h3>
        <p>果径 ${item.diameter}mm ｜ 单果 ${item.weight}g ｜ 着色 ${item.color}%</p>
        <p class="defect">瑕疵：${item.defect}</p>
      </div>
    </article>`;
}

function render() {
  const visible = store.filter === '全部'
    ? annotations
    : annotations.filter((a) => a.grade === store.filter);
  root.querySelector('.example-grid').innerHTML = visible.map(cardHtml).join('');
  root.querySelector('.count').textContent = `${visible.length} 个样品`;
  hasRenderedOnce = true;
}

function renderError(message) {
  root.querySelector('.example-grid').innerHTML = `
    <div class="error-box" role="alert">
      <p><strong>例图加载失败</strong></p>
      <p class="error-detail">${message}</p>
      <button class="retry-btn" type="button">重试</button>
    </div>`;
}

function init() {
  if (initPromise) return initPromise; // 单飞：跨断点并发 mount 不会二次 fetch
  performance.mark('examples:init-start');
  initPromise = (async () => {
    try {
      annotations = await fetchAnnotations();
      loadError = null;
      render();
      performance.mark('examples:init-end');
      performance.measure('examples:init', 'examples:init-start', 'examples:init-end');
    } catch (err) {
      initPromise = null; // 数据失败后允许重试
      loadError = err.message || String(err);
      renderError(loadError);
      performance.mark('examples:init-error');
    }
  })();
  return initPromise;
}

export async function mountExamples(host, { eager = false } = {}) {
  forceEager = forceEager || eager;
  // 单例宿主节点：窄↔宽切换只是把同一个 DOM 节点搬到不同容器
  if (!root) {
    root = document.createElement('section');
    root.className = 'panel examples-panel';
    root.setAttribute('aria-label', '例图注释');
    root.innerHTML = `
      <header class="panel-head">
        <h2>例图与注释 <span class="count"></span></h2>
        <p class="sub">图片与标注数据在打开本区时才获取</p>
      </header>
      <div class="panel-scroll">
        <div class="example-grid" aria-live="polite">
          <p class="loading-hint">正在加载例图…</p>
        </div>
      </div>`;
    root.addEventListener('click', (e) => {
      if (e.target.closest('.retry-btn')) {
        root.querySelector('.example-grid').innerHTML = '<p class="loading-hint">正在重试…</p>';
        init();
      }
    });
    subscribe((evt) => {
      if (evt.type === 'filter' && annotations) render();
    });
  }
  host.appendChild(root);
  if (!annotations && !loadError) await init();
  else if (loadError) renderError(loadError);
  else render();
  return root;
}

export function isExamplesMounted() {
  return root !== null;
}
