import { SHEET_HEIGHT } from '../config';
import type { ArchiveManifest, Block, PageDef, TableSpec } from '../types';
import { h, svgIcon } from './dom';

/** 渲染单个书页的全部内容（纯函数式构建节点）。
 *  表格页返回 TableDom 句柄，由 PaneView 驱动加载状态与图片挂载。 */

export interface TableDom {
  frame: HTMLDivElement;
  imageHost: HTMLDivElement;
  skeleton: HTMLDivElement;
  progressBar: HTMLDivElement;
  progressText: HTMLSpanElement;
  retryBanner: HTMLDivElement;
  bannerText: HTMLSpanElement;
  errorBox: HTMLDivElement;
  errorMsg: HTMLParagraphElement;
  retryBtn: HTMLButtonElement;
}

export interface RenderedPage {
  content: HTMLElement;
  table?: TableDom;
}

export function renderPageContent(
  manifest: ArchiveManifest,
  page: PageDef,
  pageIndex: number,
  onRetryTable: () => void,
): RenderedPage {
  switch (page.kind) {
    case 'cover':
      return { content: renderCover(manifest) };
    case 'toc':
      return { content: renderToc(manifest) };
    case 'table': {
      const table = manifest.tables[page.tableId ?? ''];
      if (!table) return { content: renderMissingTable(page) };
      return renderTablePage(page, pageIndex, table, onRetryTable);
    }
    default:
      return { content: renderTextPage(page, pageIndex) };
  }
}

function renderCover(manifest: ArchiveManifest): HTMLElement {
  const meta = (label: string, value: string) =>
    h('div', {
      class: 'cover-meta-item',
      children: [
        h('div', { class: 'cover-meta-label', text: label }),
        h('div', { class: 'cover-meta-value', text: value }),
      ],
    });

  return h('section', {
    class: 'doc-cover',
    style: { minHeight: `${SHEET_HEIGHT}px` },
    children: [
      h('div', { class: 'doc-cover-kicker', text: 'OFFLINE ARCHIVE · 离线档案' }),
      h('h1', { class: 'doc-cover-title', text: manifest.title }),
      h('p', { class: 'doc-cover-sub', text: manifest.subtitle }),
      h('div', {
        class: 'doc-cover-meta',
        children: [
          meta('档案编号', manifest.code),
          meta('版本', `V${manifest.version}`),
          meta('发布单位', manifest.issuer),
          meta('更新日期', manifest.updatedAt),
          meta('页数', `${manifest.pages.length} 页`),
          meta(
            '高精度表',
            `${Object.keys(manifest.tables).length} 张（2600×1800 固定规格）`,
          ),
        ],
      }),
    ],
  });
}

function renderToc(manifest: ArchiveManifest): HTMLElement {
  const items = manifest.pages.map((page, index) =>
    h('li', {
      class: `toc-item${page.kind === 'table' ? ' is-table' : ''}`,
      children: [
        h('span', { class: 'toc-index', text: String(index + 1).padStart(2, '0') }),
        h('span', { class: 'toc-name', text: page.title }),
        h('span', { class: 'toc-dots' }),
        h('span', { class: 'toc-page', text: `${index + 1}` }),
      ],
    }),
  );

  return h('section', {
    children: [
      pageHead('目录', 1),
      h('ul', { class: 'toc-list', children: items }),
    ],
  });
}

function renderTextPage(page: PageDef, pageIndex: number): HTMLElement {
  const blocks = (page.blocks ?? []).map(renderBlock);
  return h('section', {
    dataset: { pageIndex: String(pageIndex) },
    children: [pageHead(page.title, pageIndex + 1), ...blocks],
  });
}

function renderBlock(block: Block): Node {
  switch (block.kind) {
    case 'heading':
      return h(`h${block.level}`, {
        class: block.level === 2 ? 'doc-h2' : 'doc-h3',
        text: block.text,
      });
    case 'paragraph':
      return h('p', { class: 'doc-p', text: block.text });
    case 'quote':
      return h('blockquote', { class: 'doc-quote', text: block.text });
    case 'note':
      return h('div', {
        class: 'doc-note',
        children: [
          block.label ? h('span', { class: 'doc-note-label', text: block.label }) : null,
          document.createTextNode(block.text),
        ],
      });
    case 'list':
      return h('ul', {
        class: `doc-list${block.ordered ? ' is-ordered' : ''}`,
        children: block.items.map((item) => h('li', { text: item })),
      });
  }
}

function pageHead(title: string, pageNo: number): HTMLElement {
  return h('header', {
    class: 'doc-page-head',
    children: [
      h('span', { class: 'doc-page-no', text: `PAGE ${String(pageNo).padStart(2, '0')}` }),
      h('h1', { class: 'doc-page-title', text: title }),
    ],
  });
}

function renderMissingTable(page: PageDef): HTMLElement {
  return h('section', {
    children: [
      pageHead(page.title, 0),
      h('div', {
        class: 'doc-note',
        children: [
          h('span', { class: 'doc-note-label', text: '数据缺失' }),
          document.createTextNode('该页引用的高精度表清单数据不存在，请检查档案夹具。'),
        ],
      }),
    ],
  });
}

function renderTablePage(
  page: PageDef,
  pageIndex: number,
  table: TableSpec,
  onRetryTable: () => void,
): RenderedPage {
  const imageHost = h('div', { class: 'table-image-host' });

  const progressBar = h('div', { class: 'table-progress-bar' });
  const progressText = h('span', {
    class: 'table-progress-text',
    text: '正在连接高精度表资源…',
  });

  const skeleton = h('div', {
    class: 'table-skeleton',
    dataset: { testid: 'table-skeleton' },
    children: [
      h('div', { class: 'table-spinner' }),
      h('div', { class: 'table-progress', children: [progressBar] }),
      progressText,
    ],
  });

  const bannerText = h('span', { text: '临时失败，正在自动重试…' });
  const retryBanner = h('div', {
    class: 'table-retry-banner',
    hidden: true,
    children: [svgIcon('M12 8v5m0 3.5v.5M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z'), bannerText],
  });

  const errorMsg = h('p', { class: 'table-error-msg', text: '' });
  const retryBtn = h('button', {
    class: 'retry-btn',
    type: 'button',
    dataset: { testid: 'table-retry' },
    text: '重新加载本表',
    events: { click: () => onRetryTable() },
  });
  const errorBox = h('div', {
    class: 'table-error',
    hidden: true,
    dataset: { testid: 'table-error' },
    children: [
      h('div', { class: 'table-error-title', text: '高精度表暂时无法读取' }),
      errorMsg,
      retryBtn,
    ],
  });

  const frame = h('div', {
    class: 'table-frame',
    dataset: { testid: 'table-frame', tableId: table.id },
    style: { aspectRatio: `${table.width} / ${table.height}` },
    attrs: { role: 'img', 'aria-label': `${table.code} ${table.title}，高精度表图片` },
    children: [imageHost, skeleton, retryBanner, errorBox],
  });

  const metaChip = (label: string, value: string) =>
    h('span', {
      class: 'table-meta-chip',
      children: [h('span', { text: label }), h('code', { text: value })],
    });

  const metaRow = h('div', {
    class: 'table-meta-row',
    children: [
      metaChip('原始像素', `${table.width}×${table.height}`),
      metaChip('表格规模', `${table.columns} 列 × ${table.rows} 行`),
      metaChip('资源', table.src),
      table.bytes !== undefined ? metaChip('固定体积', formatBytes(table.bytes)) : null,
    ],
  });

  const caption = h('p', {
    class: 'table-caption',
    children: [
      h('strong', { text: `${table.code}　${table.title}　` }),
      document.createTextNode(table.caption),
    ],
  });

  const content = h('section', {
    dataset: { pageIndex: String(pageIndex), pageKind: 'table' },
    children: [
      pageHead(page.title, pageIndex + 1),
      caption,
      h('figure', { class: 'table-figure', children: [frame, metaRow] }),
    ],
  });

  return {
    content,
    table: {
      frame,
      imageHost,
      skeleton,
      progressBar,
      progressText,
      retryBanner,
      bannerText,
      errorBox,
      errorMsg,
      retryBtn,
    },
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
