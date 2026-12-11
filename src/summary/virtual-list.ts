// 定高虚拟列表：12000 条记录只挂载可视窗口 + overscan 的行 DOM。
// 定位一律通过 id -> index 映射；scrollToId 是“稳定标识直达”在列表侧的落点。

import type { CalibrationRecord } from '../core/types';

export const ROW_HEIGHT = 64;
const OVERSCAN = 6;

export interface VirtualListCallbacks {
  renderRow: (record: CalibrationRecord, index: number, selected: boolean) => string;
  onSelect: (id: string, source: 'pointer' | 'keyboard') => void;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class VirtualList {
  private readonly container: HTMLElement;
  private readonly spacer: HTMLDivElement;
  private readonly rowsLayer: HTMLDivElement;
  private readonly cb: VirtualListCallbacks;
  private items: readonly CalibrationRecord[] = [];
  private idToIndex = new Map<string, number>();
  private selectedId: string | null = null;
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private destroyed = false;

  constructor(container: HTMLElement, cb: VirtualListCallbacks) {
    this.container = container;
    this.cb = cb;
    container.classList.add('virtual-list');
    container.setAttribute('role', 'listbox');
    container.setAttribute('aria-label', '校准记录摘要列表');
    container.tabIndex = 0;

    this.spacer = document.createElement('div');
    this.spacer.className = 'vl-spacer';
    this.rowsLayer = document.createElement('div');
    this.rowsLayer.className = 'vl-rows';
    this.spacer.appendChild(this.rowsLayer);
    container.appendChild(this.spacer);

    container.addEventListener('scroll', this.handleScroll, { passive: true });
    container.addEventListener('click', this.handleClick);
    container.addEventListener('keydown', this.handleKeyDown);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.scheduleRender());
      this.resizeObserver.observe(container);
    }
    this.render();
  }

  setItems(items: readonly CalibrationRecord[], options: { keepScroll?: boolean } = {}): void {
    this.items = items;
    this.idToIndex = new Map(items.map((r, i) => [r.id, i]));
    this.spacer.style.height = `${items.length * ROW_HEIGHT}`;
    if (!options.keepScroll) this.container.scrollTop = 0;
    this.scheduleRender();
  }

  getItems(): readonly CalibrationRecord[] {
    return this.items;
  }

  setSelected(id: string | null): void {
    if (this.selectedId === id) return;
    this.selectedId = id;
    this.scheduleRender();
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  /** 按稳定 id 滚动到对应行并确保其被渲染；返回是否找到 */
  scrollToId(id: string, align: 'start' | 'center' = 'center'): boolean {
    const index = this.idToIndex.get(id);
    if (index === undefined) return false;
    const top = index * ROW_HEIGHT;
    const viewH = this.container.clientHeight || 600;
    const target = align === 'center'
      ? top - viewH / 2 + ROW_HEIGHT / 2
      : top;
    this.container.scrollTop = Math.max(0, target);
    this.render();
    return true;
  }

  scrollToIndex(index: number): void {
    const clamped = Math.max(0, Math.min(index, this.items.length - 1));
    this.container.scrollTop = clamped * ROW_HEIGHT;
    this.render();
  }

  /** 返回某 id 行当前相对视口的中心坐标（供自动化/图形交叉定位复用） */
  getRowScreenCenter(id: string): { x: number; y: number } | null {
    const index = this.idToIndex.get(id);
    if (index === undefined) return null;
    const rect = this.container.getBoundingClientRect();
    const y = index * ROW_HEIGHT - this.container.scrollTop + ROW_HEIGHT / 2;
    if (y < 0 || y > rect.height) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + y };
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.resizeObserver?.disconnect();
    this.container.removeEventListener('scroll', this.handleScroll);
    this.container.removeEventListener('click', this.handleClick);
    this.container.removeEventListener('keydown', this.handleKeyDown);
    this.spacer.remove();
  }

  private scheduleRender = (): void => {
    if (this.destroyed || this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.render();
    });
  };

  private handleScroll = (): void => {
    this.scheduleRender();
  };

  private handleClick = (ev: MouseEvent): void => {
    const row = (ev.target as HTMLElement).closest<HTMLElement>('[data-record-id]');
    if (!row || !this.container.contains(row)) return;
    const id = row.dataset.recordId;
    if (id) this.cb.onSelect(id, 'pointer');
  };

  private handleKeyDown = (ev: KeyboardEvent): void => {
    if (this.items.length === 0) return;
    const currentIndex = this.selectedId ? this.idToIndex.get(this.selectedId) ?? -1 : -1;
    let next = -1;
    if (ev.key === 'ArrowDown') next = Math.min(this.items.length - 1, currentIndex + 1);
    else if (ev.key === 'ArrowUp') next = Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1);
    else if (ev.key === 'PageDown') next = Math.min(this.items.length - 1, Math.max(0, currentIndex) + 10);
    else if (ev.key === 'PageUp') next = Math.max(0, Math.max(0, currentIndex) - 10);
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = this.items.length - 1;
    else return;
    ev.preventDefault();
    const record = this.items[next];
    if (record) {
      this.scrollToIndex(next);
      this.cb.onSelect(record.id, 'keyboard');
    }
  };

  private render(): void {
    if (this.destroyed) return;
    const scrollTop = this.container.scrollTop;
    const viewH = this.container.clientHeight || 600;
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const visibleCount = Math.ceil(viewH / ROW_HEIGHT) + OVERSCAN * 2;
    const end = Math.min(this.items.length, start + visibleCount);
    const offsetY = start * ROW_HEIGHT;

    let html = '';
    for (let i = start; i < end; i++) {
      const r = this.items[i];
      html += this.cb.renderRow(r, i, r.id === this.selectedId);
    }
    this.rowsLayer.style.transform = `translateY(${offsetY}px)`;
    this.rowsLayer.innerHTML = html;
  }
}
