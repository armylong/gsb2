/*
 * measure.js —— 「测量工具」按需功能模块
 *
 * 由分类页「测量工具」按钮或独立页 measure-page.js 加载，按需请求：
 *   - assets/css/tool.css                   （工具样式）
 *   - assets/data/measure-presets.json      （比例尺/换算辅助数据）
 *   - assets/data/diagrams.json             （复用图解底图作为测量底图）
 *   - assets/js/diagram-render.js           （共享绘图 chunk，随本模块静态导入）
 *
 * 交互：在图上点击两个端点，模块把屏幕坐标换算回 SVG 用户坐标，
 * 按所选预设的 unitsPerCm 换算成长度（cm）。
 */

import { asset, injectCss, escapeHtml, lazyLog } from './base.js';
import { diagramSvgMarkup, toSvgPoint } from './diagram-render.js';

const ART_CSS_HREF = asset('assets/css/diagram-art.css');
const CSS_HREF = asset('assets/css/tool.css');
const PRESETS_URL = asset('assets/data/measure-presets.json');
const DIAGRAMS_URL = asset('assets/data/diagrams.json');

export async function mountMeasure(root, ctx = {}) {
  const { specId, categorySlug } = ctx;
  lazyLog('measure', ART_CSS_HREF, 'inject shared art css');
  injectCss(ART_CSS_HREF);
  lazyLog('measure', CSS_HREF, 'inject tool css');
  injectCss(CSS_HREF);

  lazyLog('measure', PRESETS_URL, 'fetch presets data');
  const [presetsDoc, diagramsDoc] = await Promise.all([
    fetch(PRESETS_URL, { headers: { Accept: 'application/json' } }).then((r) => {
      if (!r.ok) throw new Error(`measure-presets.json HTTP ${r.status}`);
      return r.json();
    }),
    fetch(DIAGRAMS_URL, { headers: { Accept: 'application/json' } }).then((r) => {
      if (!r.ok) throw new Error(`diagrams.json HTTP ${r.status}`);
      return r.json();
    })
  ]);

  const presets = presetsDoc.presets || [];
  if (presets.length === 0) throw new Error('measure-presets.json 中没有比例尺预设');
  const diagram = diagramsDoc.diagrams?.[specId];
  if (!diagram) throw new Error(`diagrams.json 中找不到标本 ${specId} 的底图数据`);

  let preset = presets.find((p) => p.id === presetsDoc.defaultPreset) || presets[0];
  /** @type {{x:number,y:number}[]} */
  let points = [];

  root.innerHTML = `
    <div class="measure-workbench" data-measure-root="${escapeHtml(specId)}">
      <div class="measure-stage">
        ${diagramSvgMarkup(diagram, { className: 'measure-svg', annotations: false })}
        <p class="measure-hint">
          <strong>操作：</strong>在下图上依次点击两个端点测量距离；再次点击将开始新测量。
          当前底图：${escapeHtml(diagram.title)}
        </p>
      </div>
      <aside class="measure-panel">
        <label class="field" for="measure-preset">比例尺预设（来自辅助数据）
          <select id="measure-preset" data-measure-preset>
            ${presets.map((p) => `<option value="${escapeHtml(p.id)}"${p.id === preset.id ? ' selected' : ''}>${escapeHtml(p.name)}（${p.unitsPerCm} 单位/cm）</option>`).join('')}
          </select>
        </label>
        <p class="measure-preset-note" data-measure-preset-note>${escapeHtml(preset.note)}</p>

        <div class="measure-result-box" data-measure-result-box>
          <span class="result-label">测得长度</span>
          <output data-measure-result data-testid="measure-result">—</output>
          <span class="result-sub" data-measure-units>等待点击两个端点</span>
        </div>

        <ul class="measure-point-list" data-measure-points aria-live="polite">
          <li>尚未选取端点</li>
        </ul>

        <div class="measure-actions">
          <button type="button" class="btn btn-primary btn-sm" data-measure-clear>清除测量</button>
          <a class="btn btn-sm btn-ghost" href="${asset(`categories/${categorySlug || ''}/measure.html?spec=${encodeURIComponent(specId)}`)}">独立页打开 ↗</a>
        </div>
      </aside>
    </div>`;

  const svg = root.querySelector('svg.measure-svg');
  const view = root.querySelector('[data-measure-root]');
  const overlayNs = 'http://www.w3.org/2000/svg';
  const overlay = document.createElementNS(overlayNs, 'g');
  overlay.setAttribute('class', 'm-overlay');
  svg.appendChild(overlay);

  const resultEl = root.querySelector('[data-measure-result]');
  const unitsEl = root.querySelector('[data-measure-units]');
  const pointsEl = root.querySelector('[data-measure-points]');
  const noteEl = root.querySelector('[data-measure-preset-note]');
  const presetSelect = root.querySelector('[data-measure-preset]');

  function renderOverlay() {
    overlay.innerHTML = '';
    if (points.length >= 1) {
      const p0 = points[0];
      const c = document.createElementNS(overlayNs, 'circle');
      c.setAttribute('class', 'm-point');
      c.setAttribute('cx', p0.x); c.setAttribute('cy', p0.y); c.setAttribute('r', 6);
      overlay.appendChild(c);
    }
    if (points.length === 1) {
      // 等待第二点时的提示虚线圈由鼠标移动补充，这里只画首点
    }
    if (points.length >= 2) {
      const [p0, p1] = points;
      const line = document.createElementNS(overlayNs, 'line');
      line.setAttribute('class', 'm-line');
      line.setAttribute('x1', p0.x); line.setAttribute('y1', p0.y);
      line.setAttribute('x2', p1.x); line.setAttribute('y2', p1.y);
      overlay.appendChild(line);
      for (const p of [p1]) {
        const c = document.createElementNS(overlayNs, 'circle');
        c.setAttribute('class', 'm-point');
        c.setAttribute('cx', p.x); c.setAttribute('cy', p.y); c.setAttribute('r', 6);
        overlay.appendChild(c);
      }
      const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const cm = dist / preset.unitsPerCm;
      const mx = (p0.x + p1.x) / 2;
      const my = (p0.y + p1.y) / 2;
      const tag = document.createElementNS(overlayNs, 'g');
      tag.setAttribute('transform', `translate(${mx.toFixed(1)} ${(my - 14).toFixed(1)})`);
      const bg = document.createElementNS(overlayNs, 'rect');
      bg.setAttribute('class', 'm-distance-bg');
      bg.setAttribute('x', '-46'); bg.setAttribute('y', '-13');
      bg.setAttribute('width', '92'); bg.setAttribute('height', '24');
      bg.setAttribute('rx', '12');
      const text = document.createElementNS(overlayNs, 'text');
      text.setAttribute('class', 'm-distance-tag');
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('y', '5');
      text.textContent = `${cm.toFixed(2)} cm`;
      tag.append(bg, text);
      overlay.appendChild(tag);

      resultEl.textContent = `${cm.toFixed(2)} cm`;
      unitsEl.textContent = `图上距离 ${dist.toFixed(1)} 单位 ÷ ${preset.unitsPerCm} 单位/cm（${preset.name}）`;
      view.dataset.measureCm = cm.toFixed(2);
      view.dataset.measureDist = dist.toFixed(1);
    } else {
      resultEl.textContent = '—';
      unitsEl.textContent = '等待点击两个端点';
      delete view.dataset.measureCm;
      delete view.dataset.measureDist;
    }

    pointsEl.innerHTML = points.length === 0
      ? '<li>尚未选取端点</li>'
      : points.map((p, i) => `<li>端点 ${i + 1}：SVG 坐标 (${p.x.toFixed(0)}, ${p.y.toFixed(0)})</li>`).join('');
  }

  function onSvgClick(event) {
    const p = toSvgPoint(svg, event);
    if (points.length >= 2) points = [p]; // 开始新一轮测量
    else points.push(p);
    renderOverlay();
  }
  svg.addEventListener('click', onSvgClick);

  presetSelect.addEventListener('change', () => {
    preset = presets.find((p) => p.id === presetSelect.value) || preset;
    noteEl.textContent = preset.note;
    renderOverlay(); // 用新比例尺重算已有端点
  });

  root.querySelector('[data-measure-clear]').addEventListener('click', () => {
    points = [];
    renderOverlay();
  });

  renderOverlay();
  view.dataset.ready = 'true';
  view.dataset.feature = 'measure';

  return {
    destroy() {
      svg.removeEventListener('click', onSvgClick);
      root.innerHTML = '';
    }
  };
}
