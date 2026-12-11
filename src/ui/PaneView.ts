import {
  SHEET_WIDTH,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
} from '../config';
import { loadArchiveIndex, loadManifest, tableImageUrl } from '../data/ArchiveRepository';
import { MARKS, markOnce, afterPaint } from '../perf';
import { viewStateRegistry } from '../state/ViewStateRegistry';
import type { ArchiveManifest, ArchiveViewState, SlotId, TablePhase } from '../types';
import {
  loadTableImage,
  TableAbortedError,
  TableLoadError,
} from '../net/TableLoader';
import { docHash, defaultCompareHash } from '../router';
import { h, svgIcon } from './dom';
import { formatBytes, renderPageContent, type TableDom } from './pageRenderer';
import type { PaneDebugInfo } from '../debug';

export interface PaneOptions {
  slot: SlotId;
  accent: 'a' | 'b' | 'solo';
  archiveId: string;
  /** 并排模式显示关闭按钮；单份直达模式不显示 */
  showClose: boolean;
  onClose?: () => void;
  /** 头部档案选择器切换档案（路由模式下由 Workbench 改 hash） */
  onSwitchArchive: (archiveId: string) => void;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** 一个窗格 = 一份档案的完整独立阅读会话。
 *  所有缩放/滚动/页码/下载控制器都是实例字段，两个窗格之间没有任何共享可变状态。 */
export class PaneView {
  readonly root: HTMLElement;

  private readonly opts: PaneOptions;
  private readonly archiveId: string;

  private manifest: ArchiveManifest | null = null;
  private state: ArchiveViewState;

  private readonly headTitle: HTMLElement;
  private readonly headCode: HTMLElement;
  private readonly archiveSelect: HTMLSelectElement;
  private readonly pageInput: HTMLInputElement;
  private readonly pageTotal: HTMLElement;
  private readonly prevBtn: HTMLButtonElement;
  private readonly nextBtn: HTMLButtonElement;
  private readonly zoomLabel: HTMLButtonElement;
  private readonly zoomRange: HTMLInputElement;
  private readonly viewport: HTMLDivElement;
  private readonly sizer: HTMLDivElement;
  private readonly sheet: HTMLDivElement;
  private readonly statusBar: HTMLDivElement;
  private readonly statusText: HTMLSpanElement;
  private readonly statusPage: HTMLSpanElement;

  private tableDom: TableDom | null = null;
  private tableScope: AbortController | null = null;
  private tablePhase: TablePhase | null = null;
  private currentTableUrl: string | null = null;

  private readonly resizeObserver: ResizeObserver;
  private scrollRaf = 0;
  private disposed = false;

  private drag: {
    pointerId: number;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null = null;

  constructor(options: PaneOptions) {
    this.opts = options;
    this.archiveId = options.archiveId;
    this.state = viewStateRegistry.get(this.archiveId);

    this.root = h('section', {
      class: 'pane',
      dataset: { slot: options.slot, accent: options.accent, archive: this.archiveId },
      attrs: { 'aria-label': `档案窗格：${this.archiveId}` },
    });

    // ---- 头部 ----
    this.headTitle = h('div', { class: 'pane-title', text: '正在打开档案…' });
    this.headCode = h('div', { class: 'pane-code', text: this.archiveId });

    this.archiveSelect = h('select', {
      class: 'archive-select',
      dataset: { testid: 'archive-select' },
      attrs: { 'aria-label': '切换本窗格的档案' },
      events: {
        change: () => this.opts.onSwitchArchive(this.archiveSelect.value),
      },
    }) as HTMLSelectElement;

    const tagText = options.slot === 'left' ? '左栏' : options.slot === 'right' ? '右栏' : '单档';
    const headActions: HTMLElement[] = [this.archiveSelect];

    if (options.slot !== 'single') {
      headActions.push(
        h('a', {
          class: 'direct-link',
          dataset: { testid: 'single-direct' },
          attrs: { href: docHash(this.archiveId), title: '在单份页面直达这份档案' },
          children: [
            svgIcon('M14 3h7v7M21 3l-9 9M19 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5'),
            '单份直达',
          ],
        }),
      );
    }

    if (options.showClose && options.onClose) {
      headActions.push(
        h('button', {
          class: 'icon-btn is-danger',
          type: 'button',
          dataset: { testid: 'pane-close' },
          attrs: { 'aria-label': '关闭本窗格档案', title: '关闭这份档案（中止其全部下载）' },
          children: [svgIcon('M6 6l12 12M18 6 6 18')],
          events: { click: () => this.opts.onClose?.() },
        }) as HTMLButtonElement,
      );
    }

    const head = h('header', {
      class: 'pane-head',
      children: [
        h('span', { class: 'pane-slot-tag', text: tagText }),
        h('div', { class: 'pane-title-wrap', children: [this.headTitle, this.headCode] }),
        h('div', { class: 'pane-head-actions', children: headActions }),
      ],
    });

    // ---- 工具条 ----
    this.prevBtn = h('button', {
      class: 'nav-btn',
      type: 'button',
      dataset: { testid: 'page-prev' },
      attrs: { 'aria-label': '上一页', title: '上一页（←）' },
      text: '‹',
      events: { click: () => this.gotoPage(this.state.pageIndex - 1) },
    }) as HTMLButtonElement;

    this.pageInput = h('input', {
      class: 'page-input',
      attrs: {
        type: 'text',
        inputmode: 'numeric',
        'aria-label': '跳转到页码',
        value: String(this.state.pageIndex + 1),
        'data-testid': 'page-input',
        autocomplete: 'off',
      },
      events: {
        keydown: (event) => {
          const e = event as KeyboardEvent;
          if (e.key === 'Enter') {
            this.commitPageInput();
            this.pageInput.blur();
          } else if (e.key === 'Escape') {
            this.syncPageControls();
            this.pageInput.blur();
          }
        },
        change: () => this.commitPageInput(),
      },
    }) as HTMLInputElement;

    this.pageTotal = h('span', { class: 'page-total', text: '/ –' });

    this.nextBtn = h('button', {
      class: 'nav-btn',
      type: 'button',
      dataset: { testid: 'page-next' },
      attrs: { 'aria-label': '下一页', title: '下一页（→）' },
      text: '›',
      events: { click: () => this.gotoPage(this.state.pageIndex + 1) },
    }) as HTMLButtonElement;

    this.zoomLabel = h('button', {
      class: 'zoom-reset',
      type: 'button',
      dataset: { testid: 'zoom-reset' },
      attrs: { title: '恢复适应宽度（0）', 'aria-label': '恢复适应宽度' },
      text: '100%',
      events: { click: () => this.resetFit() },
    }) as HTMLButtonElement;

    const zoomOut = h('button', {
      class: 'nav-btn zoom-btn',
      type: 'button',
      dataset: { testid: 'zoom-out' },
      attrs: { 'aria-label': '缩小比例', title: '缩小（-）' },
      text: '－',
      events: { click: () => this.zoomBy(1 / ZOOM_STEP) },
    }) as HTMLButtonElement;

    const zoomIn = h('button', {
      class: 'nav-btn zoom-btn',
      type: 'button',
      dataset: { testid: 'zoom-in' },
      attrs: { 'aria-label': '放大比例', title: '放大（+）' },
      text: '＋',
      events: { click: () => this.zoomBy(ZOOM_STEP) },
    }) as HTMLButtonElement;

    this.zoomRange = h('input', {
      class: 'zoom-range',
      attrs: {
        type: 'range',
        min: String(Math.round(ZOOM_MIN * 100)),
        max: String(Math.round(ZOOM_MAX * 100)),
        step: '5',
        value: '100',
        'aria-label': '显示比例',
        'data-testid': 'zoom-range',
      },
      events: {
        input: () => this.changeZoom(Number(this.zoomRange.value) / 100),
      },
    }) as HTMLInputElement;

    const hint = h('span', {
      class: 'toolbar-hint',
      children: [
        h('span', { class: 'kbd', text: '←' }),
        document.createTextNode(' 翻页　'),
        h('span', { class: 'kbd', text: '+/-' }),
        document.createTextNode(' 比例　拖动可平移'),
      ],
    });

    const toolbar = h('div', {
      class: 'pane-toolbar',
      children: [
        h('div', { class: 'tool-group', children: [this.prevBtn, this.pageInput, this.pageTotal, this.nextBtn] }),
        h('span', { class: 'tool-sep' }),
        h('div', {
          class: 'tool-group',
          children: [zoomOut, this.zoomLabel, zoomIn, this.zoomRange],
        }),
        hint,
      ],
    });

    // ---- 阅读视口 ----
    this.sheet = h('div', {
      class: 'sheet',
      dataset: { testid: 'sheet' },
      style: { width: `${SHEET_WIDTH}px`, minHeight: '1160px' },
    }) as HTMLDivElement;
    this.sizer = h('div', { class: 'sheet-sizer', dataset: { testid: 'sheet-sizer' }, children: [this.sheet] });
    this.viewport = h('div', {
      class: 'viewport can-drag',
      dataset: { testid: 'viewport' },
      attrs: { tabindex: '0', role: 'region', 'aria-label': '档案阅读区，滚轮滚动，按住拖动平移' },
      children: [this.sizer],
      events: {
        scroll: this.onScroll,
        pointerdown: this.onPointerDown as EventListener,
        pointermove: this.onPointerMove as EventListener,
        pointerup: this.onPointerUp as EventListener,
        pointercancel: this.onPointerUp as EventListener,
        keydown: this.onKeyDown as EventListener,
      },
    }) as HTMLDivElement;

    // ---- 状态条 ----
    this.statusText = h('span', { class: 'status-text', text: '正在载入档案清单与正文…' });
    this.statusPage = h('span', { class: 'status-page', text: '' });
    this.statusBar = h('div', {
      class: 'pane-status',
      dataset: { testid: 'pane-status', tone: 'idle' },
      children: [
        h('span', { class: 'status-dot' }),
        this.statusText,
        h('span', { class: 'status-spacer' }),
        this.statusPage,
      ],
    });

    this.root.append(head, toolbar, this.viewport, this.statusBar);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.viewport);

    // 首屏交互控件已呈现（首个输入控件出现时间的起点标记）
    void afterPaint().then(() => markOnce(MARKS.firstInput));

    this.populateArchiveOptions();
    void this.loadArchive();
  }

  // ---------------------------------------------------------------- 档案加载

  private async populateArchiveOptions(): Promise<void> {
    try {
      const index = await loadArchiveIndex();
      if (this.disposed) return;
      for (const entry of index.archives) {
        const option = h('option', {
          attrs: { value: entry.id },
          text: `${entry.title}（${entry.code}）`,
        }) as HTMLOptionElement;
        this.archiveSelect.appendChild(option);
      }
      this.archiveSelect.value = this.archiveId;
    } catch {
      /* 索引失败时仍可按路由 id 尝试加载清单 */
    }
  }

  private async loadArchive(): Promise<void> {
    this.setStatus('loading', '正在载入档案清单与普通正文…');
    try {
      const manifest = await loadManifest(this.archiveId);
      if (this.disposed) return;
      this.manifest = manifest;
      this.state = viewStateRegistry.get(this.archiveId);
      this.archiveSelect.value = this.archiveId;
      this.headTitle.textContent = manifest.title;
      this.headCode.textContent = `${manifest.code} · V${manifest.version} · ${manifest.pages.length} 页`;
      this.renderCurrentPage();
    } catch (error) {
      if (this.disposed) return;
      this.showBootError(error instanceof Error ? error.message : String(error));
    }
  }

  private showBootError(message: string): void {
    this.headTitle.textContent = '档案无法打开';
    this.headCode.textContent = this.archiveId;
    this.viewport.replaceChildren();
    const homeLink = h('a', {
      class: 'ghost-btn',
      attrs: { href: defaultCompareHash() },
      text: '回到并排审查',
    });
    const retryBtn = h('button', {
      class: 'primary-btn',
      type: 'button',
      dataset: { testid: 'pane-retry' },
      text: '重试打开',
      events: { click: () => void this.loadArchive() },
    });
    this.viewport.appendChild(
      h('div', {
        class: 'pane-error',
        dataset: { testid: 'pane-error' },
        children: [
          h('div', {
            class: 'empty-icon',
            children: [svgIcon('M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z')],
          }),
          h('h2', { class: 'empty-title', text: '这份档案暂时打不开' }),
          h('p', { class: 'empty-desc', text: message }),
          h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }, children: [retryBtn, homeLink] }),
        ],
      }),
    );
    this.setStatus('error', '档案清单或正文加载失败');
  }

  // ---------------------------------------------------------------- 页面渲染

  private currentPage() {
    if (!this.manifest) return null;
    return this.manifest.pages[this.state.pageIndex] ?? this.manifest.pages[0] ?? null;
  }

  private renderCurrentPage(): void {
    const manifest = this.manifest;
    if (!manifest) return;
    const page = manifest.pages[this.state.pageIndex] ?? manifest.pages[0];
    if (!page) return;

    this.abortTableScope();
    this.tableDom = null;
    this.tablePhase = null;
    this.currentTableUrl = null;

    this.sheet.dataset.pageKind = page.kind;
    this.sheet.replaceChildren();

    const rendered = renderPageContent(manifest, page, this.state.pageIndex, () => {
      void this.loadTable();
    });
    this.sheet.appendChild(rendered.content);
    this.tableDom = rendered.table ?? null;

    const scale = this.currentScale();
    this.layoutSheet(scale);
    this.syncZoomControls(scale);
    this.syncPageControls();
    this.updateStatusForPage(page.kind, page.title);

    void afterPaint().then(() => markOnce(MARKS.firstText));

    const ratio = this.state.ratios[String(this.state.pageIndex)] ?? { x: 0, y: 0 };
    requestAnimationFrame(() => this.restoreScrollRatio(ratio));

    if (page.kind === 'table') {
      void this.loadTable();
    }
  }

  private updateStatusForPage(kind: string, title: string): void {
    const pageNo = this.state.pageIndex + 1;
    const total = this.manifest?.pages.length ?? 0;
    this.statusPage.textContent = `${pageNo} / ${total} 页`;
    if (kind === 'table') {
      this.setStatus('idle', `表页：${title}，高精度图仅在本页查看时下载`);
    } else if (kind === 'cover') {
      this.setStatus('idle', '封面与档案信息（普通正文已可用）');
    } else if (kind === 'toc') {
      this.setStatus('idle', '目录页');
    } else {
      this.setStatus('idle', `正文页：${title}`);
    }
  }

  private setStatus(
    tone: 'idle' | 'loading' | 'retry' | 'error' | 'ready',
    text: string,
  ): void {
    this.statusBar.dataset.tone = tone;
    this.statusText.textContent = text;
  }

  // ---------------------------------------------------------------- 翻页

  gotoPage(index: number): void {
    if (!this.manifest || this.disposed) return;
    const total = this.manifest.pages.length;
    const next = clamp(Math.trunc(index), 0, total - 1);
    if (next === this.state.pageIndex) {
      this.syncPageControls();
      return;
    }
    this.state = viewStateRegistry.setPage(this.archiveId, next);
    this.renderCurrentPage();
  }

  private commitPageInput(): void {
    const raw = this.pageInput.value.trim();
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n >= 1) this.gotoPage(n - 1);
    else this.syncPageControls();
  }

  private syncPageControls(): void {
    const total = this.manifest?.pages.length ?? 0;
    this.pageInput.value = String(this.state.pageIndex + 1);
    this.pageTotal.textContent = total > 0 ? `/ ${total}` : '/ –';
    this.prevBtn.disabled = this.state.pageIndex <= 0;
    this.nextBtn.disabled = total === 0 || this.state.pageIndex >= total - 1;
  }

  // ---------------------------------------------------------------- 缩放

  private fitScale(): number {
    // viewport 左右内边距共 52px
    const available = this.viewport.clientWidth - 52;
    return clamp(available / SHEET_WIDTH, ZOOM_MIN, ZOOM_MAX);
  }

  private currentScale(): number {
    return this.state.zoomMode === 'fit' ? this.fitScale() : this.state.zoom;
  }

  private layoutSheet(scale: number = this.currentScale()): void {
    this.sheet.style.transform = `scale(${scale})`;
    const height = this.sheet.offsetHeight || 1160;
    this.sizer.style.width = `${SHEET_WIDTH * scale}px`;
    this.sizer.style.height = `${height * scale}px`;
  }

  private syncZoomControls(scale: number): void {
    const percent = Math.round(scale * 100);
    this.zoomLabel.textContent = `${percent}%`;
    this.zoomRange.value = String(clamp(percent, Number(this.zoomRange.min), Number(this.zoomRange.max)));
  }

  private viewportCenterClient(): { x: number; y: number } {
    const rect = this.viewport.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  /** 把视口内某个客户点换算成书页设计坐标（缩放前坐标系）。 */
  private clientToSheet(clientX: number, clientY: number, scale: number): { x: number; y: number } {
    const rect = this.sheet.getBoundingClientRect();
    return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
  }

  /** 缩放后让同一个书页点仍停在同一个客户点（以视口中心为锚，避免跳动）。 */
  private anchorToClient(clientX: number, clientY: number, point: { x: number; y: number }, scale: number): void {
    const rect = this.sheet.getBoundingClientRect();
    const desiredLeft = clientX - point.x * scale;
    const desiredTop = clientY - point.y * scale;
    this.viewport.scrollLeft += rect.left - desiredLeft;
    this.viewport.scrollTop += rect.top - desiredTop;
  }

  private changeZoom(nextRaw: number): void {
    if (!this.manifest || this.disposed) return;
    const before = this.currentScale();
    const next = clamp(nextRaw, ZOOM_MIN, ZOOM_MAX);
    const center = this.viewportCenterClient();
    const point = this.clientToSheet(center.x, center.y, before);

    this.state = viewStateRegistry.setZoom(this.archiveId, 'fixed', next);
    this.layoutSheet(next);
    this.anchorToClient(center.x, center.y, point, next);
    this.syncZoomControls(next);
    this.captureScroll();
  }

  private zoomBy(factor: number): void {
    this.changeZoom(this.currentScale() * factor);
  }

  private resetFit(): void {
    if (!this.manifest || this.disposed) return;
    const ratio = this.readRatio();
    const fit = this.fitScale();
    this.state = viewStateRegistry.setZoom(this.archiveId, 'fit', fit);
    this.layoutSheet(fit);
    this.syncZoomControls(fit);
    requestAnimationFrame(() => this.restoreScrollRatio(ratio));
  }

  // ---------------------------------------------------------------- 滚动位置

  private readRatio(): { x: number; y: number } {
    const maxX = this.viewport.scrollWidth - this.viewport.clientWidth;
    const maxY = this.viewport.scrollHeight - this.viewport.clientHeight;
    return {
      x: maxX > 0 ? clamp(this.viewport.scrollLeft / maxX, 0, 1) : 0,
      y: maxY > 0 ? clamp(this.viewport.scrollTop / maxY, 0, 1) : 0,
    };
  }

  private captureScroll(): void {
    const ratio = this.readRatio();
    viewStateRegistry.setRatio(this.archiveId, String(this.state.pageIndex), ratio.x, ratio.y);
    // setRatio 会生成新的状态对象，刷新本地引用，保证随后的 resize/调试读到最新比例
    this.state = viewStateRegistry.get(this.archiveId);
  }

  private restoreScrollRatio(ratio: { x: number; y: number }): void {
    const maxX = this.viewport.scrollWidth - this.viewport.clientWidth;
    const maxY = this.viewport.scrollHeight - this.viewport.clientHeight;
    this.viewport.scrollLeft = ratio.x * maxX;
    this.viewport.scrollTop = ratio.y * maxY;
    this.captureScroll();
  }

  private onScroll = (): void => {
    if (this.scrollRaf) return;
    this.scrollRaf = requestAnimationFrame(() => {
      this.scrollRaf = 0;
      if (!this.disposed) this.captureScroll();
    });
  };

  private handleResize(): void {
    if (this.disposed || !this.manifest) return;
    const key = String(this.state.pageIndex);
    const ratio = this.state.ratios[key] ?? { x: 0, y: 0 };
    const scale = this.currentScale();
    this.layoutSheet(scale);
    this.syncZoomControls(scale);
    // 等浏览器按新尺寸完成布局后，按归一化比例回到原位置
    requestAnimationFrame(() => {
      if (!this.disposed) this.restoreScrollRatio(ratio);
    });
  }

  // ---------------------------------------------------------------- 拖拽平移

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, select, a, .table-error, .table-retry-banner')) return;
    this.drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: this.viewport.scrollLeft,
      scrollTop: this.viewport.scrollTop,
    };
    try {
      this.viewport.setPointerCapture(event.pointerId);
    } catch {
      /* 某些环境下指针已释放 */
    }
    this.viewport.classList.add('is-dragging');
  };

  private onPointerMove = (event: PointerEvent): void => {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    this.viewport.scrollLeft = drag.scrollLeft - dx;
    this.viewport.scrollTop = drag.scrollTop - dy;
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.drag || event.pointerId !== this.drag.pointerId) return;
    this.drag = null;
    this.viewport.classList.remove('is-dragging');
    try {
      this.viewport.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    this.captureScroll();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.gotoPage(this.state.pageIndex + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.gotoPage(this.state.pageIndex - 1);
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      this.zoomBy(ZOOM_STEP);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      this.zoomBy(1 / ZOOM_STEP);
    } else if (event.key === '0') {
      event.preventDefault();
      this.resetFit();
    }
  };

  // ---------------------------------------------------------------- 高精度表

  private abortTableScope(): void {
    this.tableScope?.abort();
    this.tableScope = null;
  }

  private async loadTable(): Promise<void> {
    const page = this.currentPage();
    const dom = this.tableDom;
    if (!this.manifest || !page?.tableId || !dom) return;
    const table = this.manifest.tables[page.tableId];
    if (!table) return;

    const url = tableImageUrl(this.manifest, table.src);
    this.currentTableUrl = url;

    const scope = new AbortController();
    this.tableScope = scope;
    this.tablePhase = { phase: 'loading', attempt: 1, loaded: 0, total: 0 };

    // 重置表格框到加载态（占位框始终保留固定宽高比，不产生布局偏移）
    dom.errorBox.hidden = true;
    dom.retryBanner.hidden = true;
    dom.skeleton.hidden = false;
    dom.progressBar.style.width = '0%';
    dom.progressText.textContent = '正在连接高精度表资源…';
    this.setStatus('loading', `表 ${table.code}（${table.id}）开始按需下载`);

    try {
      const result = await loadTableImage(url, {
        signal: scope.signal,
        archiveId: this.archiveId,
        tableId: table.id,
        onPhase: (phase) => {
          this.tablePhase = phase;
          this.applyTablePhase(phase, dom, table.code);
        },
      });

      if (scope.signal.aborted || this.disposed || this.tableDom !== dom) return;

      this.showTableImage(dom, result.blobUrl, table);
      this.tablePhase = { phase: 'ready', bytes: result.bytes };
      this.setStatus(
        'ready',
        `表 ${table.code} 已呈现 · ${formatBytes(result.bytes)} · 原图 ${table.width}×${table.height}`,
      );
    } catch (error) {
      if (scope.signal.aborted || this.disposed || this.tableDom !== dom) return;
      if (error instanceof TableAbortedError) return;
      const message = error instanceof TableLoadError ? error.message : '高精度表下载失败';
      this.tablePhase = { phase: 'error', message };
      dom.skeleton.hidden = true;
      dom.retryBanner.hidden = true;
      dom.errorBox.hidden = false;
      dom.errorMsg.textContent = message;
      this.setStatus('error', `表 ${table.code} 读取失败：${message}（可点“重新加载本表”）`);
    }
  }

  private applyTablePhase(phase: TablePhase, dom: TableDom, code: string): void {
    if (phase.phase === 'loading') {
      dom.skeleton.hidden = false;
      dom.errorBox.hidden = true;
      dom.retryBanner.hidden = true;
      if (phase.total > 0) {
        const percent = Math.min(100, Math.round((phase.loaded / phase.total) * 100));
        dom.progressBar.style.width = `${percent}%`;
        dom.progressText.textContent = `下载中 ${formatBytes(phase.loaded)} / ${formatBytes(phase.total)} · 第 ${phase.attempt} 次尝试`;
      } else {
        dom.progressBar.style.width = '30%';
        dom.progressText.textContent = `已接收 ${formatBytes(phase.loaded)} · 第 ${phase.attempt} 次尝试`;
      }
      this.setStatus('loading', `表 ${code} 下载中（第 ${phase.attempt} 次尝试）`);
    } else if (phase.phase === 'retrying') {
      dom.retryBanner.hidden = false;
      dom.bannerText.textContent = `临时失败：${phase.reason}；${Math.round(phase.delayMs / 1000)} 秒后第 ${phase.attempt} 次尝试`;
      dom.progressText.textContent = `等待重试（第 ${phase.attempt} 次尝试）…`;
      this.setStatus('retry', `表 ${code} 临时失败，${Math.round(phase.delayMs / 1000)}s 后自动重试`);
    } else if (phase.phase === 'error') {
      dom.skeleton.hidden = true;
      dom.retryBanner.hidden = true;
      dom.errorBox.hidden = false;
      dom.errorMsg.textContent = phase.message;
    }
  }

  private showTableImage(dom: TableDom, blobUrl: string, table: { code: string; title: string; width: number; height: number }): void {
    dom.skeleton.hidden = true;
    dom.retryBanner.hidden = true;
    dom.errorBox.hidden = true;

    const img = h('img', {
      dataset: { testid: 'table-image' },
      attrs: {
        src: blobUrl,
        alt: `${table.code} ${table.title}（高精度表原图 ${table.width}×${table.height}）`,
        width: String(table.width),
        height: String(table.height),
        draggable: 'false',
        decoding: 'async',
      },
    }) as HTMLImageElement;

    img.addEventListener('load', () => {
      if (img.naturalWidth > 0) markOnce(MARKS.firstTableImage);
    });
    if (typeof img.decode === 'function') {
      void img.decode().then(() => markOnce(MARKS.firstTableImage)).catch(() => {
        /* load 事件仍会标记 */
      });
    }
    dom.imageHost.replaceChildren(img);
  }

  // ---------------------------------------------------------------- 调试/销毁

  /** 供自动化脚本调用的缩放入口（与工具条按钮同一实现）。 */
  debugZoomBy(factor: number): void {
    this.zoomBy(factor);
  }

  debugFocusViewport(): void {
    this.viewport.focus();
  }

  debugSnapshot(): PaneDebugInfo {
    const page = this.currentPage();
    const table = page?.tableId ? this.manifest?.tables[page.tableId] : undefined;
    return {
      slot: this.opts.slot,
      accent: this.opts.accent,
      archiveId: this.archiveId,
      archiveTitle: this.manifest?.title ?? null,
      pageIndex: this.state.pageIndex,
      pageCount: this.manifest?.pages.length ?? 0,
      pageKind: page?.kind ?? 'loading',
      zoomMode: this.state.zoomMode,
      scale: Math.round(this.currentScale() * 1000) / 1000,
      ratios: this.state.ratios,
      tablePages: this.manifest
        ? this.manifest.pages.map((p, i) => (p.kind === 'table' ? i : -1)).filter((i) => i >= 0)
        : [],
      currentTable: table
        ? {
            tableId: table.id,
            code: table.code,
            url: this.currentTableUrl ?? tableImageUrl(this.manifest!, table.src),
            phase: this.tablePhase,
          }
        : null,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.abortTableScope();
    this.resizeObserver.disconnect();
    if (this.scrollRaf) cancelAnimationFrame(this.scrollRaf);
    this.root.remove();
  }
}
