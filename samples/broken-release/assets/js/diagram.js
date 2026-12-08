/*
 * diagram.js —— 「图解」按需功能模块
 *
 * 由分类页的「查看图解」按钮经动态 import(asset('assets/js/diagram.js')) 加载，
 * 或由独立页 diagram-page.js 加载。加载后才会请求：
 *   - assets/css/diagram.css      （工具样式，按需注入）
 *   - assets/data/diagrams.json   （图解标注辅助数据）
 *   - assets/data/flora.json      （取分类与例图信息）
 *   - assets/img/<cat>.svg        （标本例图）
 */

import { asset, injectCss, escapeHtml, lazyLog } from './base.js';
import { diagramSvgMarkup } from './diagram-render.js';

const ART_CSS_HREF = asset('assets/css/diagram-art.css');
const CSS_HREF = asset('assets/css/diagram.css');
const DIAGRAMS_URL = asset('assets/data/diagrams.json');
const FLORA_URL = asset('assets/data/flora.json');

export async function mountDiagram(root, ctx = {}) {
  const { specId, categorySlug } = ctx;
  lazyLog('diagram', ART_CSS_HREF, 'inject shared art css');
  injectCss(ART_CSS_HREF);
  lazyLog('diagram', CSS_HREF, 'inject css');
  injectCss(CSS_HREF);

  lazyLog('diagram', DIAGRAMS_URL, 'fetch diagrams data');
  const [diagramsDoc, floraDoc] = await Promise.all([
    fetch(DIAGRAMS_URL, { headers: { Accept: 'application/json' } }).then((r) => {
      if (!r.ok) throw new Error(`diagrams.json HTTP ${r.status}`);
      return r.json();
    }),
    fetch(FLORA_URL, { headers: { Accept: 'application/json' } }).then((r) => {
      if (!r.ok) throw new Error(`flora.json HTTP ${r.status}`);
      return r.json();
    })
  ]);

  const diagram = diagramsDoc.diagrams?.[specId];
  if (!diagram) throw new Error(`diagrams.json 中找不到标本 ${specId} 的图解数据`);

  const category = floraDoc.categories?.find((c) => c.slug === categorySlug)
    || floraDoc.categories?.find((c) => c.specimens?.some((s) => s.id === specId));
  const specimen = category?.specimens?.find((s) => s.id === specId);
  const illustrationUrl = category ? asset(category.illustration) : '';

  root.innerHTML = `
    <div class="diagram-viewer" data-diagram-root="${escapeHtml(specId)}">
      <div class="diagram-main">
        <div class="diagram-toolbar">
          <button type="button" class="btn btn-sm" data-diagram-toggle aria-pressed="false">隐藏标注</button>
          <a class="btn btn-sm btn-ghost" href="${asset(`categories/${category?.slug || categorySlug}/diagram.html?spec=${encodeURIComponent(specId)}`)}">在独立页打开 ↗</a>
        </div>
        <div class="diagram-stage">
          ${diagramSvgMarkup(diagram, { className: 'diagram-svg', annotations: true })}
          <div class="diagram-caption">
            <span>${escapeHtml(diagram.title)}</span>
            <span class="build-badge" data-diagram-base>base=${escapeHtml(globalThis.FLORA_BASE || '/')}</span>
          </div>
        </div>
      </div>
      <aside class="diagram-side">
        <figure class="diagram-photo-card">
          ${illustrationUrl ? `<img src="${illustrationUrl}" alt="${escapeHtml(category?.name || '')} 例图" data-diagram-photo loading="lazy">` : ''}
          <figcaption>${escapeHtml(category?.name || '')} · 分类例图</figcaption>
        </figure>
        <ul class="anno-list" data-anno-list>
          ${diagram.annotations.map((a, i) => `
            <li><button type="button" data-anno-focus="${a.id}" data-anno-index="${i}">${escapeHtml(a.label)}</button></li>
          `).join('')}
        </ul>
        <div class="diagram-meta-row">
          <span class="tag">标本 ${escapeHtml(specId)}</span>
          ${specimen ? `<span class="tag">${escapeHtml(specimen.name)} ${escapeHtml(specimen.latin)}</span>` : ''}
        </div>
      </aside>
    </div>`;

  const svg = root.querySelector('svg.diagram-svg');
  const view = root.querySelector('[data-diagram-root]');
  let labelsHidden = false;

  const setHighlight = (annoId) => {
    root.querySelectorAll('.anno-group').forEach((g) => {
      g.classList.toggle('is-highlight', g.dataset.annoId === annoId);
    });
    root.querySelectorAll('[data-anno-focus]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.annoFocus === annoId);
    });
  };

  // 标注列表 → 高亮图上标注
  root.querySelectorAll('[data-anno-focus]').forEach((btn) => {
    const focus = () => setHighlight(btn.dataset.annoFocus);
    btn.addEventListener('mouseenter', focus);
    btn.addEventListener('click', focus);
  });

  // 图上标注文字 → 高亮列表项
  root.querySelectorAll('.anno-label').forEach((text) => {
    text.addEventListener('mouseenter', () => setHighlight(text.dataset.annoId));
    text.addEventListener('click', () => {
      setHighlight(text.dataset.annoId);
      root.querySelector(`[data-anno-focus="${text.dataset.annoId}"]`)?.focus();
    });
  });

  // 标注显隐（供检查器断言交互）
  const toggleBtn = root.querySelector('[data-diagram-toggle]');
  toggleBtn.addEventListener('click', () => {
    labelsHidden = !labelsHidden;
    svg.classList.toggle('labels-off', labelsHidden);
    toggleBtn.setAttribute('aria-pressed', String(labelsHidden));
    toggleBtn.textContent = labelsHidden ? '显示标注' : '隐藏标注';
    view.dataset.labelsHidden = String(labelsHidden);
  });

  view.dataset.ready = 'true';
  view.dataset.feature = 'diagram';

  return {
    destroy() {
      root.innerHTML = '';
    }
  };
}
