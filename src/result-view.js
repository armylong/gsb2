// 推荐结果卡片渲染：说明页手动路径与试姿页姿势路径共用同一套展示。
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

export function resultCardHtml(r, { compact = false } = {}) {
  const d = r.distance;
  const alignmentBlock = r.alignment
    ? `
    <div class="rec-alignment tone-${r.alignment.score >= 78 ? 'good' : 'warn'}">
      <div class="rec-alignment-head">
        <span class="rec-alignment-status">${escapeHtml(r.alignment.statusText)}</span>
        <span class="rec-score-num">${r.alignment.score} 分</span>
      </div>
      <div class="rec-meta-row">画面人物占比 ${Math.round((r.alignment.coverage || 0) * 100)}% · 水平位置 ${Math.round(
        (r.alignment.centerX || 0.5) * 100,
      )}%</div>
      ${(r.alignmentHints || []).map((h) => `<p class="rec-hint">${escapeHtml(h)}</p>`).join('')}
      ${
        compact &&
        r.alignment.suggestedDistanceCm &&
        r.alignment.suggestedDistanceCm !== r.input.distanceCm
          ? `<button type="button" class="btn btn-small btn-ghost" data-action="apply-suggested-distance" data-distance="${r.alignment.suggestedDistanceCm}">采用建议距离 ${r.alignment.suggestedDistanceCm}cm</button>`
          : ''
      }
    </div>`
    : '';

  return `
  <div class="rec-head">
    <span class="rec-fit rec-fit-${r.fit.tone}">${escapeHtml(r.fit.label)}</span>
    <h3>${escapeHtml(r.sku.name)}</h3>
    <p class="rec-dims">建议尺寸 <strong>${r.sku.widthCm} × ${r.sku.heightCm} cm</strong><span class="rec-dims-unit">（宽 × 高）</span></p>
  </div>
  <div class="rec-distance rec-distance-${d.tone}">
    <span class="rec-dot" aria-hidden="true"></span>
    <p><strong>${escapeHtml(d.label)}</strong>：${escapeHtml(d.advice)}</p>
  </div>
  ${alignmentBlock}
  <dl class="rec-metrics">
    <div><dt>身高估算眼高</dt><dd>${r.metrics.eyeCm} cm</dd></div>
    <div><dt>光学最小镜高</dt><dd>${r.metrics.theoryMinHeightCm} cm</dd></div>
    <div><dt>计算镜高下限</dt><dd>${r.metrics.needHeightCm} cm</dd></div>
    <div><dt>计算镜宽下限</dt><dd>${r.metrics.needWidthCm} cm</dd></div>
  </dl>
  <p class="rec-place">安装位置：${escapeHtml(r.placement.note)}</p>
  <ul class="rec-reasons">
    ${r.reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}
  </ul>
  ${
    !compact
      ? `<div class="rec-cta">
          <button type="button" class="btn btn-primary" data-action="start-camera">带这组尺寸去姿势对齐</button>
          <button type="button" class="btn btn-ghost" data-action="start-sample">先用本地样片看看</button>
        </div>`
      : ''
  }`;
}

export function paintResult(element, result, options) {
  if (!element) return;
  element.innerHTML = resultCardHtml(result, options);
}
