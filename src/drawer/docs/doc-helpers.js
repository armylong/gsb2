// 两篇故障稿共用的章节骨架：每个 section 末尾带阅读进度条，
// 基线与优化版用不同方式驱动同一条 fill，视觉终点完全一致。
export function section(no, title, bodyHtml) {
  return (
    `<section class="doc-section" id="doc-sec-${no}">` +
    `<h3><span class="doc-section__no">${no}</span><span>${title}</span></h3>` +
    bodyHtml +
    `<span class="doc-section__progress" aria-hidden="true">` +
    `<span class="doc-section__progress-fill"></span></span>` +
    `</section>`
  );
}

export function callout(html, danger = false) {
  return `<div class="doc-callout${danger ? ' doc-callout--danger' : ''}">${html}</div>`;
}

// rows 的每个单元格都是可信的 HTML 片段（标签/文案由本仓库生成）
export function table(headers, rows) {
  const head = '<tr>' + headers.map((h) => `<th>${h}</th>`).join('') + '</tr>';
  const body = rows
    .map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>')
    .join('');
  return `<table class="doc-table"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}
