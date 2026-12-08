/*
 * app.js —— 全站共享脚本（首屏加载）
 * 职责：导航当前态、分类页「图解 / 测量工具」按需浮层的加载与生命周期、
 * 加载失败时把「实际请求的错误地址」显示在面板中（供检查器归因）。
 */

import { asset, escapeHtml, lazyLog } from './base.js';

/* ---------------- 导航当前态 ---------------- */

function initNavState() {
  const body = document.body;
  const currentCat = body.dataset.category || '';
  const page = body.dataset.page || '';
  document.querySelectorAll('.site-nav a[data-nav]').forEach((link) => {
    const key = link.dataset.nav;
    const active = (page === 'home' && key === 'home') || (currentCat && key === currentCat);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

/* ---------------- 按需功能浮层 ---------------- */

const FEATURE_META = {
  diagram: { title: '形态图解（按需模块）', buttonLabel: '查看图解' },
  measure: { title: '测量工具（按需模块）', buttonLabel: '测量工具' }
};

function closeOverlay(overlay, trigger) {
  document.removeEventListener('keydown', onOverlayKeydown);
  overlay.remove();
  document.body.style.overflow = '';
  trigger?.focus?.();
}

function onOverlayKeydown(event) {
  if (event.key === 'Escape') {
    const overlay = document.querySelector('[data-feature-overlay]');
    if (overlay) closeOverlay(overlay, overlay._floraTrigger);
  }
}

function showError(bodyEl, feature, url, error) {
  bodyEl.innerHTML = `
    <div class="feature-error" data-feature-error role="alert">
      <div class="err-title">⚠ 按需资源加载失败：${escapeHtml(FEATURE_META[feature]?.title || feature)}</div>
      <p>功能模块或其依赖的脚本/数据没有成功加载。</p>
      <p>本次尝试请求的地址：</p>
      <code class="err-url" data-error-url="${escapeHtml(url)}">${escapeHtml(url)}</code>
      <p>浏览器报错：${escapeHtml(error?.message || String(error))}</p>
      <p>排查要点：该地址是否带有正确的发布子目录前缀（页面内 <code>window.FLORA_BASE</code>）？
         子目录部署时，按需脚本不得使用硬编码的站点根绝对路径 <code>/assets/…</code>。</p>
    </div>`;
  bodyEl.dataset.error = 'true';
}

async function openFeature(trigger) {
  const feature = trigger.dataset.action === 'open-diagram' ? 'diagram' : 'measure';
  const categorySlug = trigger.dataset.category || document.body.dataset.category || '';
  const specId = trigger.dataset.spec || document.body.dataset.spec || '';

  // 已打开则不重复
  if (document.querySelector('[data-feature-overlay]')) return;

  trigger.disabled = true;
  const overlay = document.createElement('div');
  overlay.className = 'feature-overlay';
  overlay.dataset.featureOverlay = feature;
  overlay.innerHTML = `
    <div class="feature-panel" role="dialog" aria-modal="true" aria-labelledby="flora-panel-title">
      <header class="panel-head">
        <h2 id="flora-panel-title">${escapeHtml(FEATURE_META[feature].title)} · ${escapeHtml(specId)}</h2>
        <button type="button" class="panel-close" data-feature-close aria-label="关闭面板">×</button>
      </header>
      <div class="feature-body" data-feature-body>
        <div class="feature-loading">
          <div class="spinner" aria-hidden="true"></div>
          正在按需加载 ${escapeHtml(feature)} 脚本、样式与辅助数据…
        </div>
      </div>
    </div>`;
  overlay._floraTrigger = trigger;
  document.body.appendChild(overlay);
  document.body.style.overflow = 'hidden';

  const bodyEl = overlay.querySelector('[data-feature-body]');
  const closeBtn = overlay.querySelector('[data-feature-close]');
  closeBtn.focus();

  const doClose = () => closeOverlay(overlay, trigger);
  closeBtn.addEventListener('click', doClose);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) doClose(); });
  document.addEventListener('keydown', onOverlayKeydown);

  let url = '';
  try {
    if (feature === 'diagram') {
      url = asset('assets/js/diagram.js');
      lazyLog('diagram', url, 'dynamic import()');
      const mod = await import(url);
      await mod.mountDiagram(bodyEl, { specId, categorySlug });
    } else {
      url = asset('assets/js/measure.js');
      lazyLog('measure', url, 'dynamic import()');
      const mod = await import(url);
      await mod.mountMeasure(bodyEl, { specId, categorySlug });
    }
  } catch (error) {
    // 动态 import 失败（常见于错误的绝对路径 404）会在这里被捕获并展示实际 URL
    // eslint-disable-next-line no-console
    console.error(`[flora:lazy] feature=${feature} FAILED url=${url}`, error);
    showError(bodyEl, feature, url, error);
  } finally {
    trigger.disabled = false;
  }
}

function initFeatureButtons() {
  document.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action="open-diagram"],[data-action="open-measure"]');
    if (btn) {
      event.preventDefault();
      openFeature(btn);
    }
  });
}

/* ---------------- 启动 ---------------- */

initNavState();
initFeatureButtons();

// 供检查器/调试读取的运行态
window.__flora = {
  base: (typeof globalThis !== 'undefined' && globalThis.FLORA_BASE) || '/',
  asset
};
