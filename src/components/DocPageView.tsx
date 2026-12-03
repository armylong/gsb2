import { DOC_PAGES, type DocBlock, type DocPage } from '../data/docs';
import { scrollToSection } from '../router';
import { openPalette } from '../palette';
import { quickRun } from '../quick';

function BlockView({ block }: { block: DocBlock }) {
  switch (block.type) {
    case 'p':
      return <p className="doc-p">{block.text}</p>;
    case 'list':
      return (
        <ul className="doc-list">
          {(block.items ?? []).map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      );
    case 'steps':
      return (
        <ol className="doc-steps">
          {(block.items ?? []).map((item, i) => (
            <li key={i}>
              <span className="step-num">{i + 1}</span>
              <span>{item}</span>
            </li>
          ))}
        </ol>
      );
    case 'table':
      return (
        <div className="table-wrap">
          <table className="doc-table">
            <thead>
              <tr>
                {block.head?.map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows?.map((row, ri) => (
                <tr key={ri}>
                  {row.map((cell, ci) => (
                    <td key={ci}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'callout':
      return (
        <div className={`callout callout-${block.tone ?? 'note'}`}>
          {block.title && <div className="callout-title">{block.tone === 'warn' ? '🚨 ' : block.tone === 'tip' ? '💡 ' : '📌 '}{block.title}</div>}
          <p>{block.text}</p>
        </div>
      );
    default:
      return null;
  }
}

/** 10 个文档页中 8 个通用页面的渲染器：正文 + 右侧本页目录（home / equipment 为定制交互页）。 */
export function DocPageView({ pageId }: { pageId: string }) {
  const page: DocPage = DOC_PAGES[pageId];
  return (
    <div className="doc-page">
      <section className="page-hero">
        <div className="page-hero-main">
          <div className="page-hero-icon" aria-hidden="true">{page.icon}</div>
          <div>
            <div className="page-hero-meta">
              <span className="chip">{page.group}</span>
              <span className="chip chip-ghost">更新于 {page.updated}</span>
            </div>
            <h1>{page.title}</h1>
            <p className="page-summary">{page.summary}</p>
            <div className="page-hero-actions">
              <button type="button" className="btn btn-primary" onClick={() => openPalette('')}>
                <span>⚡</span> 用命令面板打开本页命令 <kbd>⌘K</kbd>
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void quickRun({ type: 'copy-page-link' }, '复制本页链接')}>
                🔗 复制本页链接
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="doc-layout">
        <article className="doc-article">
          {page.sections.map((section) => (
            <section key={section.id} id={`sec-${section.id}`} className="doc-section">
              <h2>{section.heading}</h2>
              {section.blocks.map((block, i) => (
                <BlockView key={i} block={block} />
              ))}
            </section>
          ))}

          <div className="doc-bottom-cta">
            <div>
              <strong>不想逐层翻导航？</strong>
              <p>按 <kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>，输入「{page.title.slice(0, 2)}」或任意别称即可找到本页章节与全站命令。</p>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => openPalette()}>打开命令面板</button>
          </div>
        </article>

        <aside className="doc-toc" aria-label="本页目录">
          <div className="toc-title">本页目录</div>
          {page.sections.map((s, i) => (
            <button key={s.id} type="button" className="toc-link" onClick={() => scrollToSection(s.id)}>
              <span className="toc-index">{String(i + 1).padStart(2, '0')}</span>
              {s.heading}
            </button>
          ))}
          <div className="toc-note">
            这些章节也已作为「当前页可用」命令进入面板，搜索章节名即可跳转。
          </div>
        </aside>
      </div>
    </div>
  );
}
