// 摘要视图：顶栏筛选控件 + 虚拟列表 + 记录详情。
// 它不持有“当前路由”的概念，只负责把状态渲染出来，并把用户意图通过回调上交 App。

import type { ConsoleState } from '../core/state';
import type { CalibrationRecord, FilterCriteria } from '../core/types';
import type { SummaryDataset } from '../core/data';
import { FilterPipeline, ViewCommitGuard, StaleRunError } from '../core/filter';
import { STATUS_META } from '../core/relations';
import { perf } from '../core/perf';
import { VirtualList, escapeHtml } from './virtual-list';

export interface SummaryViewDeps {
  dataset: SummaryDataset;
  onSelect: (id: string, source: 'pointer' | 'keyboard') => void;
  onExpand: (id: string) => void;
  onToast: (message: string) => void;
  /** 搜索框内容即时变化（用于同步状态/hash；筛选计算本身防抖） */
  onQueryChange?: (query: string) => void;
}

const DEBOUNCE_MS = 120;

export class SummaryView {
  private readonly input: HTMLInputElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly statusSelect: HTMLSelectElement;
  private readonly batchSelect: HTMLSelectElement;
  private readonly countEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly detailEl: HTMLElement;
  private readonly listHost: HTMLElement;
  private readonly emptyEl: HTMLDivElement;
  private readonly deps: SummaryViewDeps;
  private readonly pipeline: FilterPipeline;
  private readonly commitGuard = new ViewCommitGuard();
  private readonly list: VirtualList;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private selectedId: string | null = null;
  private lastResultAt = 0;
  private lastScanMs = 0;
  private lastMatched = 0;

  constructor(elements: {
    input: HTMLInputElement;
    clearBtn: HTMLButtonElement;
    statusSelect: HTMLSelectElement;
    batchSelect: HTMLSelectElement;
    countEl: HTMLElement;
    statusEl: HTMLElement;
    detailEl: HTMLElement;
    listHost: HTMLElement;
  }, deps: SummaryViewDeps) {
    this.input = elements.input;
    this.clearBtn = elements.clearBtn;
    this.statusSelect = elements.statusSelect;
    this.batchSelect = elements.batchSelect;
    this.countEl = elements.countEl;
    this.statusEl = elements.statusEl;
    this.detailEl = elements.detailEl;
    this.listHost = elements.listHost;
    this.deps = deps;
    this.pipeline = new FilterPipeline(deps.dataset.records);

    for (const batch of deps.dataset.index.batchIds) {
      const opt = document.createElement('option');
      opt.value = batch;
      opt.textContent = batch;
      this.batchSelect.appendChild(opt);
    }

    this.list = new VirtualList(this.listHost, {
      renderRow: (r, _i, selected) => this.renderRow(r, selected),
      onSelect: (id, source) => this.handleRowSelect(id, source),
    });

    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'list-empty-overlay';
    this.emptyEl.hidden = true;
    this.emptyEl.innerHTML = '没有符合条件的校准记录。<br/>试试更换关键词，或清空状态 / 批次筛选。';
    this.listHost.appendChild(this.emptyEl);

    this.input.addEventListener('input', this.handleQueryInput);
    this.clearBtn.addEventListener('click', this.handleClear);
    this.statusSelect.addEventListener('change', () => {
      this.scheduleRun(0);
    });
    this.batchSelect.addEventListener('change', () => {
      this.scheduleRun(0);
    });
    this.detailEl.addEventListener('click', this.handleDetailClick);
    this.listHost.addEventListener('click', this.handleListActionClick);

    this.renderDetail(null);
    this.updateClearVisibility();
  }

  getPipeline(): FilterPipeline {
    return this.pipeline;
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  focusInput(): void {
    this.input.focus();
  }

  /** 某记录行相对浏览器视口的中心坐标（自动化点击/交叉定位用），未渲染时返回 null */
  rowCenter(id: string): { x: number; y: number } | null {
    return this.list.getRowScreenCenter(id);
  }

  /** 按稳定 id 滚动列表 */
  scrollToId(id: string, align: 'start' | 'center' = 'center'): boolean {
    return this.list.scrollToId(id, align);
  }

  /** 用外部状态（hash / localStorage 恢复）同步控件值，不触发事件 */
  syncControls(state: ConsoleState): void {
    if (this.input.value !== state.query) this.input.value = state.query;
    if (this.statusSelect.value !== state.status) this.statusSelect.value = state.status;
    if (state.batch !== 'all' && !this.batchSelectOptionsHas(state.batch)) {
      this.batchSelect.value = 'all';
    } else if (this.batchSelect.value !== state.batch) {
      this.batchSelect.value = state.batch;
    }
    this.updateClearVisibility();
  }

  private batchSelectOptionsHas(batch: string): boolean {
    return [...this.batchSelect.options].some((o) => o.value === batch);
  }

  /** 由 App 在选择变化时调用：更新行选中态与详情；scroll=true 时滚动到该行 */
  setSelection(id: string | null, opts: { scroll?: boolean; align?: 'start' | 'center' } = {}): void {
    this.selectedId = id;
    this.list.setSelected(id);
    this.renderDetail(id);
    if (id && opts.scroll) {
      // 等虚拟列表完成一次渲染再滚动定位
      requestAnimationFrame(() => this.list.scrollToId(id, opts.align ?? 'center'));
    }
  }

  /** 用当前控件值立即（或防抖）执行筛选；返回 Promise 供探针等待 */
  scheduleRun(delay = DEBOUNCE_MS): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.runFilter();
    }, delay);
  }

  async runFilter(): Promise<void> {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    const criteria: FilterCriteria = {
      query: this.input.value,
      status: this.statusSelect.value as FilterCriteria['status'],
      batch: this.batchSelect.value,
    };
    const token = this.commitGuard.next();
    const started = performance.now();
    try {
      const result = await this.pipeline.run(criteria);
      // 双重提交守卫：pipeline 的代次 + 视图令牌，任一过期都不写视图
      if (!this.commitGuard.isCurrent(token) || result.gen !== this.pipeline.currentGen) return;
      this.list.setItems(result.items);
      this.lastMatched = result.matched;
      this.lastScanMs = result.scanMs;
      this.lastResultAt = performance.now() - started;
      this.countEl.textContent = result.matched.toLocaleString('zh-CN');
      this.statusEl.textContent =
        `命中 ${result.matched.toLocaleString('zh-CN')} / ${this.deps.dataset.records.length.toLocaleString('zh-CN')}` +
        ` · 扫描 ${result.scanMs.toFixed(1)}ms · 代次 #${result.gen}`;
      this.emptyEl.hidden = result.items.length !== 0;
    } catch (err) {
      if (err instanceof StaleRunError) {
        perf.counters.staleFilterRuns++;
        return; // 迟到的旧结果：丢弃，绝不动视图
      }
      throw err;
    }
  }

  /** 测试/探针用：直接设置输入值并走真实 input 事件 */
  setQueryForProbe(query: string): void {
    this.input.value = query;
    this.updateClearVisibility();
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  getDiagnostics() {
    return {
      selectedId: this.selectedId,
      matched: this.lastMatched,
      scanMs: this.lastScanMs,
      wallMs: this.lastResultAt,
      pipelineGen: this.pipeline.currentGen,
      pipelineStaleAborts: this.pipeline.staleAborts,
      renderedRowCount: this.listHost.querySelectorAll('.sum-row').length,
    };
  }

  destroy(): void {
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.input.removeEventListener('input', this.handleQueryInput);
    this.clearBtn.removeEventListener('click', this.handleClear);
    this.detailEl.removeEventListener('click', this.handleDetailClick);
    this.listHost.removeEventListener('click', this.handleListActionClick);
    this.list.destroy();
  }

  // ---------------- 事件处理 ----------------

  private handleQueryInput = (): void => {
    this.updateClearVisibility();
    this.scheduleRun();
    // 立即把查询同步给 App 状态（hash/localStorage），筛选计算本身走防抖+代次
    this.deps.onQueryChange?.(this.input.value);
  };

  private handleClear = (): void => {
    this.input.value = '';
    this.updateClearVisibility();
    this.input.focus();
    this.deps.onQueryChange?.('');
    this.scheduleRun(0);
  };

  private handleRowSelect(id: string, source: 'pointer' | 'keyboard'): void {
    this.deps.onSelect(id, source);
  }

  private handleListActionClick = (ev: MouseEvent): void => {
    const btn = (ev.target as HTMLElement).closest<HTMLElement>('[data-action="row-expand"]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (id) this.deps.onExpand(id);
  };

  private handleDetailClick = (ev: MouseEvent): void => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!el || !this.detailEl.contains(el)) return;
    const action = el.dataset.action;
    if (action === 'expand-graph' && this.selectedId) {
      this.deps.onExpand(this.selectedId);
    } else if (action === 'copy-id' && this.selectedId) {
      void this.copyText(this.selectedId, `已复制稳定标识 ${this.selectedId}`);
    } else if (action === 'copy-link' && this.selectedId) {
      const url = new URL(window.location.href);
      url.hash = `#/r/${encodeURIComponent(this.selectedId)}`;
      void this.copyText(url.toString(), '已复制该记录的直达链接');
    } else if (action === 'select-same') {
      const id = el.dataset.id;
      if (id) this.deps.onSelect(id, 'pointer');
    }
  };

  private async copyText(text: string, okMessage: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      this.deps.onToast(okMessage);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        this.deps.onToast(okMessage);
      } catch {
        this.deps.onToast('复制失败，请手动选择标识文本');
      }
      ta.remove();
    }
  }

  private updateClearVisibility(): void {
    this.clearBtn.hidden = this.input.value.length === 0;
  }

  // ---------------- 渲染 ----------------

  private renderRow(r: CalibrationRecord, selected: boolean): string {
    const st = STATUS_META[r.status];
    return `
      <div class="sum-row" data-record-id="${escapeHtml(r.id)}" role="option"
           aria-selected="${selected}" data-selected-id="${escapeHtml(r.id)}">
        <span class="status-dot status-${r.status}" title="${st.label}"></span>
        <span class="row-main">
          <span class="row-name" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
          <span class="row-sub">
            <code class="row-id">${escapeHtml(r.id)}</code>
            <span class="row-sep">·</span>
            <span>${escapeHtml(r.instrumentId)}</span>
            <span class="row-sep">·</span>
            <span>${escapeHtml(r.batchId)}</span>
            <span class="row-sep">·</span>
            <span>${escapeHtml(r.calibratedAt)}</span>
          </span>
        </span>
        <span class="row-right">
          <span class="status-chip status-${r.status}">${st.label}</span>
          <button type="button" class="row-expand-btn" data-action="row-expand" data-id="${escapeHtml(r.id)}"
                  title="展开 ${escapeHtml(r.id)} 的关系图" aria-label="展开 ${escapeHtml(r.id)} 的关系图">⌁</button>
        </span>
      </div>`;
  }

  private renderDetail(id: string | null): void {
    if (!id) {
      this.detailEl.innerHTML = `
        <div class="detail-empty">
          <strong>未选择记录</strong>
          <span>在左侧摘要列表点击任意一条记录查看完整校准信息；<br/>需要沿关系追查时，点击「展开关系图」。</span>
        </div>`;
      return;
    }
    const r = this.deps.dataset.index.get(id);
    if (!r) {
      this.detailEl.innerHTML = `<div class="detail-empty"><strong>标识不存在</strong><code>${escapeHtml(id)}</code></div>`;
      return;
    }
    const st = STATUS_META[r.status];
    const sameInstrument = this.deps.dataset.index.sameInstrumentIds(id);
    const sameNameCount = this.deps.dataset.index.sameNameIds(id).length;
    const chips = sameInstrument
      .map((sid) => {
        const current = sid === id;
        return `<button type="button" class="id-chip" data-action="select-same" data-id="${escapeHtml(sid)}"
                  aria-current="${current}" title="${current ? '当前选中' : '同仪器的另一次校准（同名记录）'}">${escapeHtml(sid)}</button>`;
      })
      .join('');

    const field = (label: string, value: string, mono = false) => `
      <div class="detail-field">
        <dt>${label}</dt>
        <dd class="${mono ? 'mono' : ''}" title="${escapeHtml(value)}">${escapeHtml(value) || '—'}</dd>
      </div>`;

    this.detailEl.innerHTML = `
      <div class="detail-head">
        <div class="detail-title">
          <h2 class="detail-name">${escapeHtml(r.name)}</h2>
          <div class="detail-id-line">
            <code class="detail-id" data-detail-id="${escapeHtml(r.id)}">${escapeHtml(r.id)}</code>
            <button type="button" class="copy-btn" data-action="copy-id">复制标识</button>
            <button type="button" class="copy-btn" data-action="copy-link">复制直达链接</button>
            <span class="status-chip status-${r.status}">${st.glyph} ${st.label} · ${r.result === 'pass' ? '合格' : r.result === 'conditional' ? '条件合格' : '不合格'}</span>
          </div>
        </div>
        <div class="detail-actions">
          <button type="button" class="primary-btn" data-action="expand-graph">
            <span aria-hidden="true">⌁</span> 展开关系图
          </button>
        </div>
      </div>
      <dl class="detail-grid">
        ${field('校准项目', `${r.item}（${r.unit}）`)}
        ${field('仪器编号', r.instrumentId, true)}
        ${field('出厂序列号', r.instrumentSerial, true)}
        ${field('校准批次', r.batchId, true)}
        ${field('校准机构', r.organization)}
        ${field('校准员', r.operator)}
        ${field('校准日期', r.calibratedAt)}
        ${field('有效期至', r.validUntil)}
        ${field('证书编号', r.certificateNo, true)}
        ${field('旧系统编号', r.legacyCode || '—', true)}
      </dl>
      <div class="same-name-note">
        <div class="note-title">同名记录甄别（展示名相同的记录共 ${sameNameCount.toLocaleString('zh-CN')} 条；以下为同一台仪器的 ${sameInstrument.length} 次周期校准）</div>
        <div class="id-chips">${chips}</div>
      </div>`;
  }
}
