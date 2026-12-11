import { h } from './dom';

export interface GridColumn<T> {
  key: string;
  title: string;
  width: number;
  render: (row: T) => string;
  /** 可编辑列：返回 input 当前应显示的值 */
  editable?: {
    value: (row: T) => string;
    onCommit: (row: T, text: string) => void;
    invalid?: (text: string, row: T) => boolean;
  };
  align?: 'left' | 'right';
}

export interface GridOptions<T> {
  getRowId: (row: T) => string;
  columns: GridColumn<T>[];
  rowHeight: number;
  overscan?: number;
  /** 切格耗时回调（性能指标用），参数为毫秒 */
  onNavigation?: (ms: number) => void;
}

/**
 * 虚拟化网格。关键设计：
 * - 只渲染可见行 + overscan，50,000 行也只有几十个 DOM 节点；
 * - 行用 data-row-id、单元格 input 用 data-cell-id 做稳定 key，
 *   滚动/窗口变窄/筛选导致可见行变化时，正在组词的 input 节点不会被重建；
 * - 组词中（isComposing）跳过所有 value 回填，且不响应方向键切格；
 * - 切格从按键到焦点出现的耗时通过 requestAnimationFrame 双帧测量。
 */
export class VirtualGrid<T> {
  readonly el: HTMLElement;
  private scrollEl: HTMLElement;
  private body: HTMLTableSectionElement;
  private spacerTop: HTMLTableRowElement;
  private spacerBottom: HTMLTableRowElement;
  private rows: T[] = [];
  private focusRowId: string | null = null;
  private focusCol = 0;
  private composingCell: string | null = null;
  /**
   * 未提交的编辑值（含组词中的半成品）。key 为 data-cell-id。
   * 只要某格被用户键入过，重渲染（判定回来、窗口变窄、滚动换可见行）就恢复这个值，
   * 而不是用 store 里的旧值覆盖；提交或 Esc 后清掉。
   */
  private pendingValues = new Map<string, string>();
  private readonly opts: GridOptions<T>;
  private rafPending = false;
  private ro: ResizeObserver;

  constructor(opts: GridOptions<T>) {
    this.opts = opts;
    const colGroup = h('colgroup');
    for (const c of opts.columns) {
      colGroup.append(h('col', { style: `width:${c.width}px` }));
    }
    const thead = h('thead', {}, h('tr', {}, ...opts.columns.map((c) => h('th', {}, c.title))));
    this.spacerTop = h('tr', { class: 'spacer-row' }, h('td'));
    this.spacerBottom = h('tr', { class: 'spacer-row' }, h('td'));
    this.body = h('tbody', {}, this.spacerTop, this.spacerBottom);
    const table = h('table', { class: 'grid' }, colGroup, thead, this.body);
    this.scrollEl = h('div', { class: 'grid-scroll', tabindex: '0' }, table);
    this.el = h('div', { class: 'grid-wrap' }, this.scrollEl);

    this.scrollEl.addEventListener('scroll', () => this.scheduleRender());
    this.ro = new ResizeObserver(() => this.scheduleRender());
    this.ro.observe(this.scrollEl);

    // 键盘导航：window 级委托。焦点实际在单元格 input 上，
    // 绑容器本身会因为事件 target 是 input 而收不到按键。
    window.addEventListener('keydown', (e) => {
      if (!this.el.contains(document.activeElement)) return;
      this.onKeyDown(e);
    });
  }

  setRows(rows: T[]): void {
    this.rows = rows;
    // 筛选后焦点行可能消失：保留它，恢复筛选时焦点还能回到原处
    if (this.focusRowId && !rows.some((r) => this.opts.getRowId(r) === this.focusRowId)) {
      this.focusRowId = null;
    }
    this.scrollEl.style.height = '62vh';
    this.render(true);
    this.scrollEl.style.minHeight = '240px';
  }

  /** 数据内容变化但行集合不变：只更新当前可见行，避免全量重建。 */
  refresh(rows: T[]): void {
    this.rows = rows;
    this.render(false);
  }

  get visibleRowCount(): number {
    return this.body.querySelectorAll('tr[data-row-id]').length;
  }

  get currentFocus(): { rowId: string; col: number } | null {
    return this.focusRowId ? { rowId: this.focusRowId, col: this.focusCol } : null;
  }

  private scheduleRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.render(false);
    });
  }

  private viewport(): { start: number; end: number; offset: number; viewH: number } {
    const rh = this.opts.rowHeight;
    const overscan = this.opts.overscan ?? 6;
    const scrollTop = this.scrollEl.scrollTop;
    const viewH = this.scrollEl.clientHeight || 480;
    const start = Math.max(0, Math.floor(scrollTop / rh) - overscan);
    const visible = Math.ceil(viewH / rh) + overscan * 2;
    const end = Math.min(this.rows.length, start + visible);
    return { start, end, offset: start * rh, viewH };
  }

  private render(resetHeights: boolean): void {
    const { start, end, offset } = this.viewport();
    const rh = this.opts.rowHeight;
    const totalH = this.rows.length * rh;
    (this.spacerTop.firstElementChild as HTMLTableCellElement).style.height = `${offset}px`;
    (this.spacerBottom.firstElementChild as HTMLTableCellElement).style.height =
      `${Math.max(0, totalH - offset - (end - start) * rh)}px`;
    if (resetHeights) {
      this.scrollEl.style.minHeight = '240px';
    }

    const wanted = new Set<string>();
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) {
      const row = this.rows[i]!;
      const id = this.opts.getRowId(row);
      wanted.add(id);
      let tr = this.body.querySelector<HTMLTableRowElement>(`tr[data-row-id="${id}"]`);
      if (!tr) {
        tr = this.buildRow(row, id);
      } else {
        this.refreshRow(tr, row, id);
      }
      frag.append(tr);
    }
    // 移除不再可见的行；但焦点行与组词中的单元格所在行绝不移除（需求 2），
    // 哪怕它已滚出视口——保住正在编辑的 DOM 节点，未选定的中文才不会丢。
    for (const old of Array.from(this.body.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]'))) {
      const id = old.dataset.rowId!;
      const keep = wanted.has(id);
      const protectedByComposition =
        this.composingCell !== null && this.composingCell.startsWith(`${id}::`);
      const protectedByFocus = id === this.focusRowId;
      if (!keep && !protectedByComposition && !protectedByFocus) old.remove();
    }
    this.body.insertBefore(frag, this.spacerBottom);
  }

  private buildRow(row: T, id: string): HTMLTableRowElement {
    const tr = h('tr', { 'data-row-id': id, style: `height:${this.opts.rowHeight}px` });
    this.opts.columns.forEach((col, ci) => {
      const td = h('td');
      if (col.align === 'right') td.style.textAlign = 'right';
      if (col.editable) {
        td.append(this.buildInput(row, id, col, ci));
      } else {
        td.textContent = col.render(row);
      }
      tr.append(td);
    });
    this.decorateRow(tr, id);
    return tr;
  }

  private refreshRow(tr: HTMLTableRowElement, row: T, id: string): void {
    tr.style.height = `${this.opts.rowHeight}px`;
    this.opts.columns.forEach((col, ci) => {
      const td = tr.children[ci] as HTMLTableCellElement;
      if (col.editable) {
        const input = td.firstElementChild as HTMLInputElement;
        const cellId = `${id}::${col.key}`;
        // 焦点/组词中绝不回填；有未提交草稿时也优先恢复草稿，
        // 保证未选定的中文不会被判定回来或重渲染冲掉。
        if (document.activeElement !== input && this.composingCell !== cellId) {
          const expected = this.pendingValues.has(cellId)
            ? (this.pendingValues.get(cellId) ?? '')
            : col.editable!.value(row);
          if (input.value !== expected) input.value = expected;
        }
      } else {
        const text = col.render(row);
        if (td.textContent !== text) td.textContent = text;
      }
    });
    this.decorateRow(tr, id);
  }

  private buildInput(row: T, id: string, col: GridColumn<T>, ci: number): HTMLInputElement {
    const cellId = `${id}::${col.key}`;
    const initial = this.pendingValues.has(cellId)
      ? (this.pendingValues.get(cellId) ?? '')
      : col.editable!.value(row);
    const input = h('input', {
      class: 'cell-input mono',
      'data-cell-id': cellId,
      'data-col': String(ci),
      value: initial
    }) as HTMLInputElement;
    // 任何键入（含 IME 组词的 insertCompositionText）都先入草稿缓存
    input.addEventListener('input', () => {
      this.pendingValues.set(cellId, input.value);
    });
    input.addEventListener('compositionstart', () => {
      this.composingCell = cellId;
      // 只切 class，不触发 render：任何行重建都会让正在组词的 input 失焦丢草稿
      input.classList.add('composing');
    });
    input.addEventListener('compositionend', () => {
      this.composingCell = null;
      input.classList.remove('composing');
      this.pendingValues.set(cellId, input.value);
    });
    input.addEventListener('blur', () => {
      // 组词中失焦不提交，避免半成品被保存
      if (this.composingCell === cellId) return;
      this.commit(input, row, col);
    });
    input.addEventListener('keydown', (e) => {
      if (this.composingCell === cellId) {
        e.stopPropagation(); // 组词期间网格不接管按键
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation(); // 已在单元格内处理，别再冒泡给网格导航
        this.commit(input, row, col);
        this.moveFocus(0, 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.pendingValues.delete(cellId);
        input.value = col.editable!.value(row);
        input.blur();
      }
    });
    input.addEventListener('focus', () => {
      this.focusRowId = id;
      this.focusCol = ci;
      // 只更新焦点样式，绝不重渲染/重建节点——否则刚获得焦点的 input 会立刻失焦，
      // 后续 compositionstart 也会作用在已脱离文档的旧节点上
      this.updateFocusDecoration();
    });
    return input;
  }

  /** 轻量焦点装饰：只切 class，不增删任何行。 */
  private updateFocusDecoration(): void {
    for (const tr of this.body.querySelectorAll<HTMLTableRowElement>('tr[data-row-id]')) {
      const id = tr.dataset.rowId!;
      tr.classList.toggle('row-focus', id === this.focusRowId);
      Array.from(tr.children).forEach((child, ci) => {
        (child as HTMLElement).classList.toggle(
          'cell-focus',
          id === this.focusRowId && ci === this.focusCol
        );
      });
    }
  }

  private commit(input: HTMLInputElement, row: T, col: GridColumn<T>): void {
    const text = input.value;
    const edit = col.editable!;
    if (edit.invalid && edit.invalid(text, row)) {
      input.classList.add('invalid');
      return;
    }
    input.classList.remove('invalid');
    // 提交成功才清草稿；下次渲染回到 store 的权威值
    this.pendingValues.delete(input.dataset.cellId!);
    edit.onCommit(row, text);
  }

  private decorateRow(tr: HTMLTableRowElement, id: string): void {
    tr.classList.toggle('row-focus', id === this.focusRowId);
    Array.from(tr.children).forEach((child, ci) => {
      const td = child as HTMLTableCellElement;
      td.classList.toggle('cell-focus', id === this.focusRowId && ci === this.focusCol);
    });
  }

  // ---------- 键盘切格 ----------
  private onKeyDown(e: KeyboardEvent): void {
    if (this.composingCell) return; // 任何组词都不切格
    // 焦点在可编辑单元格上时，按键由单元格自己的监听处理（Enter 提交等），
    // 这里只处理非编辑键（方向键切格仍可用，因为单元格没拦截它们）
    const target = e.target as HTMLElement;
    const key = e.key;
    let dr = 0;
    let dc = 0;
    if (key === 'ArrowDown' || (key === 'Enter' && target.tagName !== 'INPUT')) dr = 1;
    else if (key === 'ArrowUp') dr = -1;
    else if (key === 'ArrowRight' || (key === 'Tab' && target.tagName !== 'INPUT')) dc = e.shiftKey ? -1 : 1;
    else if (key === 'ArrowLeft') dc = -1;
    else if (key === 'Home') {
      this.focusCol = 0;
      dc = 0;
    } else if (key === 'PageDown') dr = 20;
    else if (key === 'PageUp') dr = -20;
    else return;
    e.preventDefault();
    const t0 = performance.now();
    this.moveFocus(dr, dc);
    // 双 rAF：等浏览器实际绘制出焦点框后再停表，量的是「到可见焦点出现」
    requestAnimationFrame(() =>
      requestAnimationFrame(() => this.opts.onNavigation?.(performance.now() - t0))
    );
  }

  private moveFocus(dr: number, dc: number): void {
    if (this.rows.length === 0) return;
    let idx = this.focusRowId
      ? this.rows.findIndex((r) => this.opts.getRowId(r) === this.focusRowId)
      : 0;
    if (idx < 0) idx = 0;
    const colCount = this.opts.columns.length;
    let nextCol = this.focusCol + dc;
    let nextIdx = idx + dr;
    if (nextCol < 0) {
      nextCol = colCount - 1;
      nextIdx -= 1;
    } else if (nextCol >= colCount) {
      nextCol = 0;
      nextIdx += 1;
    }
    nextIdx = Math.max(0, Math.min(this.rows.length - 1, nextIdx));
    const row = this.rows[nextIdx]!;
    this.focusRowId = this.opts.getRowId(row);
    this.focusCol = nextCol;
    this.ensureVisible(nextIdx);
    this.render(false);
    const target = this.body.querySelector<HTMLInputElement | HTMLElement>(
      `tr[data-row-id="${this.focusRowId}"] > *:nth-child(${nextCol + 1})`
    );
    if (!target) return;
    // 可编辑列聚焦 input；只读单元格给 td 加 tabindex 后聚焦，保证焦点始终可见且不丢
    const focusable = target.matches('input') ? (target as HTMLInputElement) : target;
    if (!(focusable instanceof HTMLInputElement)) focusable.setAttribute('tabindex', '-1');
    focusable.focus();
    if (focusable instanceof HTMLInputElement) focusable.select();
  }

  private ensureVisible(idx: number): void {
    const rh = this.opts.rowHeight;
    const top = idx * rh;
    const bottom = top + rh;
    const st = this.scrollEl.scrollTop;
    const vh = this.scrollEl.clientHeight;
    if (top < st) this.scrollEl.scrollTop = top;
    else if (bottom > st + vh) this.scrollEl.scrollTop = bottom - vh;
  }

  destroy(): void {
    this.ro.disconnect();
  }
}
