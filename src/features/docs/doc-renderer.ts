import type { ServiceDocument, DocSection } from '../../types';

/**
 * 文档渲染层：把 ServiceDocument 渲染为 DOM 节点（不依赖框架）。
 * 对畸形文档（sections 缺失）主动抛出带唯一标记的异常，
 * 作为第二个可控报错触发点（@audit-expect: render-throw）。
 */

export class DocRenderError extends Error {
  readonly code = 'MED-RENDER-002';
  constructor(message: string) {
    super(message);
    this.name = 'DocRenderError';
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderSection(section: DocSection, index: number): HTMLElement {
  const block = document.createElement('section');
  block.className = 'doc-section';
  block.dataset.sectionIndex = String(index);

  const heading = document.createElement('h3');
  heading.className = 'doc-section-heading';
  heading.textContent = section.heading;
  block.appendChild(heading);

  for (const paragraph of section.paragraphs ?? []) {
    const p = document.createElement('p');
    p.className = 'doc-paragraph';
    p.textContent = paragraph;
    block.appendChild(p);
  }

  if (section.steps?.length) {
    const ol = document.createElement('ol');
    ol.className = 'doc-steps';
    for (const step of section.steps) {
      const li = document.createElement('li');
      li.textContent = step;
      ol.appendChild(li);
    }
    block.appendChild(ol);
  }

  if (section.warning) {
    const warn = document.createElement('div');
    warn.className = 'doc-warning';
    warn.innerHTML = `<span class="doc-warning-icon">⚠</span><span>${escapeHtml(section.warning)}</span>`;
    block.appendChild(warn);
  }

  return block;
}

export function renderDocumentDetail(doc: ServiceDocument): HTMLElement {
  const article = document.createElement('article');
  article.className = 'doc-detail';

  const header = document.createElement('header');
  header.className = 'doc-detail-header';
  header.innerHTML = `
    <div class="doc-meta-row">
      <span class="chip chip-category">${escapeHtml(doc.category)}</span>
      <span class="chip">${escapeHtml(doc.deviceModel)} · ${escapeHtml(doc.deviceName)}</span>
      <span class="chip">${escapeHtml(doc.version)}</span>
    </div>
    <h1>${escapeHtml(doc.title)}</h1>
    <p class="doc-summary">${escapeHtml(doc.summary)}</p>
    <div class="doc-meta-line">
      <span>文档编号：${escapeHtml(doc.id)}</span>
      <span>更新日期：${escapeHtml(doc.updatedAt)}</span>
      <span>页数：${doc.pages}</span>
    </div>
  `;
  article.appendChild(header);

  const sections = doc.sections as unknown;
  if (!Array.isArray(sections)) {
    // @audit-expect: render-throw
    throw new DocRenderError(
      'MED-RENDER-002: 文档章节结构 sections 缺失，渲染中断（可控故障演练）',
    );
  }

  const body = document.createElement('div');
  body.className = 'doc-sections';
  sections.forEach((section, index) => body.appendChild(renderSection(section, index)));
  article.appendChild(body);

  const footer = document.createElement('footer');
  footer.className = 'doc-detail-footer';
  footer.textContent = `— 文档结束 · 康泰医疗售后服务文档中心 · ${doc.id} —`;
  article.appendChild(footer);

  return article;
}
