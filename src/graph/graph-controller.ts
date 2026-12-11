// GraphController：graph 懒加载模块的装配层。
// 生命周期与一次图形会话绑定：mountGraph 创建，返回的 controller.destroy()
// 会终止 Worker、断开 ResizeObserver、移除全部 DOM 与监听。

import type { SummaryDataset } from '../core/data';
import type { CameraState, GraphPersistState } from '../core/state';
import type { RelationEdge, RelationTypeId, CalibrationRecord } from '../core/types';
import { RELATION_TYPE_ORDER, RELATION_TYPES, STATUS_META } from '../core/relations';
import { perf } from '../core/perf';
import { loadRelations } from '../core/data';
import { GraphWorkerClient } from './graph-client';
import { GraphCanvas } from './graph-canvas';
import type { GraphViewData } from './protocol';
import { escapeHtml } from '../summary/virtual-list';
import './graph.css';

export interface GraphControllerDeps {
  dataset: SummaryDataset;
  initial: GraphPersistState;
  onFocusChange: (id: string) => void;
  onViewState: (patch: Partial<GraphPersistState>) => void;
  onClose: () => void;
  onCrossJump: (id: string) => void;
  onReady: (stats: GraphReadyStats) => void;
  onToast: (message: string) => void;
}

export interface GraphReadyStats {
  focusId: string;
  nodes: number;
  edges: number;
  computeMs: number;
  layoutMs: number;
  truncated: boolean;
  openToReadyMs: number;
}

export class GraphController {
  private readonly deps: GraphControllerDeps;
  private readonly root: HTMLDivElement;
  private readonly statusEl: HTMLElement;
  private readonly focusNameEl: HTMLElement;
  private readonly focusIdEl: HTMLElement;
  private readonly legendEl: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly tooltipEl: HTMLDivElement;
  private readonly overlayEl: HTMLDivElement;
  private readonly canvasEl: HTMLCanvasElement;

  private canvas: GraphCanvas | null = null;
  private client: GraphWorkerClient | null = null;
  private allEdges: RelationEdge[] = [];
  private view: GraphViewData | null = null;
  private viewGen = 0;
  private destroyed = false;
  private readonly openStartedAt = performance.now();

  private focusId: string;
  private expanded: Set<string>;
  private hiddenTypes: Set<RelationTypeId>;
  private initialCamera: CameraState | null;
  private readonly legendCountEls = new Map<RelationTypeId, HTMLElement>();

  constructor(mount: HTMLElement, deps: GraphControllerDeps) {
    this.deps = deps;
    this.focusId = deps.initial.focusId;
    this.expanded = new Set(deps.initial.expanded);
    this.hiddenTypes = new Set(deps.initial.hiddenTypes);
    this.initialCamera = deps.initial.camera;

    this.root = document.createElement('div');
    this.root.className = 'graph-shell';
    this.root.dataset.graphRoot = 'true';
    this.root.innerHTML = this.renderShell();
    mount.appendChild(this.root);

    this.statusEl = this.root.querySelector<HTMLElement>('[data-graph-status]')!;
    this.focusNameEl = this.root.querySelector<HTMLElement>('[data-graph-focus-name]')!;
    this.focusIdEl = this.root.querySelector<HTMLElement>('[data-graph-focus-id]')!;
    this.legendEl = this.root.querySelector<HTMLElement>('[data-graph-legend]')!;
    this.cardEl = this.root.querySelector<HTMLElement>('[data-graph-card]')!;
    this.tooltipEl = this.root.querySelector<HTMLDivElement>('[data-graph-tooltip]')!;
    this.overlayEl = this.root.querySelector<HTMLDivElement>('[data-graph-overlay]')!;
    this.canvasEl = this.root.querySelector<HTMLCanvasElement>('[data-graph-canvas]')!;

    this.buildLegend();
    this.updateHeader();
    this.bindEvents();
    this.setStatus('正在加载关系数据与布局引擎…', true);
    void this.init();
  }

  // ---------------- 对外 API ----------------

  focus(id: string, camera?: CameraState | null): void {
    if (!this.deps.dataset.index.has(id)) {
      this.deps.onToast(`无法聚焦：稳定标识不存在 ${id}`);
      return;
    }
    this.focusId = id;
    this.cardEl.hidden = true;
    this.updateHeader();
    this.deps.onFocusChange(id);
    void this.compute(camera ?? null);
  }

  /** 浏览器前进/后退等 hashchange 场景：用路由里的有效状态重建视图 */
  applyRouteState(g: GraphPersistState): void {
    this.expanded = new Set(g.expanded);
    this.hiddenTypes = new Set(g.hiddenTypes);
    this.refreshLegendPressed();
    if (g.focusId !== this.focusId) {
      this.focus(g.focusId, g.camera);
    } else {
      if (g.camera && this.canvas) this.canvas.setCamera(g.camera);
      void this.compute(g.camera);
    }
  }

  setTheme(dark: boolean): void {
    this.canvas?.setTheme(dark);
    this.refreshLegendColors();
  }

  getDebugApi() {
    return {
      nodeClientPos: (id: string) => this.canvas?.nodeClientPos(id) ?? null,
      visibleNodeCount: () => this.canvas?.visibleNodeCount() ?? 0,
      getCamera: () => this.canvas?.getCamera() ?? null,
      view: () => this.view,
      focusId: () => this.focusId,
    };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.viewGen++;
    this.client?.terminate();
    this.client = null;
    this.canvas?.destroy();
    this.canvas = null;
    this.root.remove();
  }

  // ---------------- 初始化与计算 ----------------

  private async init(): Promise<void> {
    try {
      perf.beginGraphPhase();
      const { edges } = await loadRelations();
      if (this.destroyed) return;
      this.allEdges = edges;
      this.client = new GraphWorkerClient(edges);
      await this.client.whenReady();
      if (this.destroyed) {
        this.client.terminate();
        return;
      }
      this.canvas = new GraphCanvas(
        this.canvasEl,
        this.overlayEl,
        this.tooltipEl,
        {
          onNodeClick: (id) => this.handleNodeClick(id),
          onBadgeClick: (id) => this.toggleExpansion(id),
          onNodeDoubleClick: (id) => this.focus(id),
          onCameraSettle: (cam) => this.deps.onViewState({ camera: cam }),
        },
      );
      this.canvas.setTheme(document.documentElement.dataset.theme === 'dark');
      this.refreshLegendColors();
      await this.compute(this.initialCamera);
      perf.collectGraphResourcesFromTiming();
    } catch (err) {
      if (this.destroyed) return;
      this.showError(err instanceof Error ? err.message : String(err));
    }
  }

  private async compute(camera: CameraState | null): Promise<void> {
    if (!this.client || !this.canvas || this.destroyed) return;
    const gen = ++this.viewGen;
    perf.counters.graphBuilds++;
    this.setStatus('布局计算中…', true);
    const previous = this.view
      ? Object.fromEntries(this.view.nodes.map((n) => [n.id, { x: n.x, y: n.y }]))
      : undefined;
    try {
      const view = await this.client.compute({
        focusId: this.focusId,
        depth: 2,
        expanded: [...this.expanded],
        hiddenTypes: [...this.hiddenTypes],
        previous,
      });
      // 代次守卫：快速切换焦点/折叠时，旧回复到达也不能覆盖当前视图
      if (this.destroyed || gen !== this.viewGen) {
        perf.counters.staleGraphReplies++;
        return;
      }
      this.view = view;
      this.canvas.setData(view, this.deps.dataset.index.byId);
      this.canvas.setExpanded(this.expanded);
      if (camera) this.canvas.setCamera(camera);
      else this.canvas.fitView();
      this.updateLegendCounts();
      this.setStatus(
        `就绪 · ${view.nodes.length} 节点 / ${view.edges.length} 边` +
          (view.truncated ? '（有界截断）' : '') +
          ` · 计算 ${view.computeMs.toFixed(1)}ms / 布局 ${view.layoutMs.toFixed(1)}ms`,
        false,
      );
      perf.mark('graph:view-ready');
      perf.collectGraphResourcesFromTiming();
      this.deps.onReady({
        focusId: view.focusId,
        nodes: view.nodes.length,
        edges: view.edges.length,
        computeMs: view.computeMs,
        layoutMs: view.layoutMs,
        truncated: view.truncated,
        openToReadyMs: performance.now() - this.openStartedAt,
      });
    } catch (err) {
      if (this.destroyed || gen !== this.viewGen) return;
      this.setStatus('布局计算失败', false);
      this.deps.onToast(err instanceof Error ? err.message : String(err));
    }
  }

  // ---------------- 交互 ----------------

  private bindEvents(): void {
    this.root.addEventListener('click', this.handleRootClick);
    this.root.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') this.deps.onClose();
  };

  private handleRootClick = (ev: MouseEvent): void => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!el || !this.root.contains(el)) return;
    const action = el.dataset.action;
    const id = el.dataset.id;
    if (action === 'close-graph') this.deps.onClose();
    else if (action === 'zoom-in') this.canvas?.zoomBy(1.25);
    else if (action === 'zoom-out') this.canvas?.zoomBy(1 / 1.25);
    else if (action === 'fit') this.canvas?.fitView();
    else if (action === 'graph-focus' && id) this.focus(id);
    else if (action === 'graph-cross' && id) this.deps.onCrossJump(id);
    else if (action === 'graph-card-close') this.hideCard();
    else if (action === 'toggle-type' && id) this.toggleType(id as RelationTypeId);
  };

  private handleNodeClick(id: string | null): void {
    if (!id) {
      this.hideCard();
      this.canvas?.setSelected(null);
      return;
    }
    this.canvas?.setSelected(id);
    this.showCard(id);
  }

  private hideCard(): void {
    this.cardEl.hidden = true;
    this.canvas?.setSelected(null);
  }

  /** 展开/折叠某个节点分支（徽标点击与自动化探针共用） */
  toggleExpansion(id: string): void {
    if (!this.deps.dataset.index.has(id)) return;
    if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    this.canvas?.setExpanded(this.expanded);
    this.deps.onViewState({ expanded: [...this.expanded] });
    void this.compute(null);
  }

  private toggleType(type: RelationTypeId): void {
    if (this.hiddenTypes.has(type)) this.hiddenTypes.delete(type);
    else this.hiddenTypes.add(type);
    this.refreshLegendPressed();
    this.deps.onViewState({ hiddenTypes: [...this.hiddenTypes] });
    void this.compute(null);
  }

  // ---------------- DOM 构建 ----------------

  private renderShell(): string {
    const dark = document.documentElement.dataset.theme === 'dark';
    const statusLegend = Object.entries(STATUS_META)
      .map(([key, meta]) =>
        `<span class="status-legend-item"><span class="status-legend-dot" data-status-dot="${key}" style="background:${dark ? meta.colorDark : meta.colorLight}"></span>${escapeHtml(meta.label)}</span>`)
      .join('');
    return `
      <div class="graph-header">
        <button type="button" class="graph-back" data-action="close-graph" data-testid="close-graph">← 返回摘要</button>
        <div class="graph-title">
          <div class="graph-title-row">
            <span class="graph-focus-name" data-graph-focus-name></span>
            <code class="graph-focus-id" data-graph-focus-id></code>
          </div>
          <span class="graph-status" data-graph-status>初始化…</span>
        </div>
        <div class="graph-tools">
          <button type="button" class="graph-tool-btn" data-action="zoom-out" title="缩小" aria-label="缩小">−</button>
          <button type="button" class="graph-tool-btn" data-action="zoom-in" title="放大" aria-label="放大">＋</button>
          <button type="button" class="graph-tool-btn" data-action="fit" title="适应画布" aria-label="适应画布">⤢</button>
        </div>
      </div>
      <div class="graph-stage" data-graph-stage>
        <canvas class="graph-canvas" data-graph-canvas tabindex="0"
                aria-label="关系图画布：滚轮缩放，拖拽平移，单击节点查看，双击聚焦"></canvas>
        <div class="graph-overlay" data-graph-overlay></div>
        <div class="graph-legend" data-graph-legend>
          <div class="graph-legend-title">关系类型（点击显隐）</div>
          <div data-legend-rows></div>
          <div class="graph-status-legend">${statusLegend}</div>
        </div>
        <div class="graph-tooltip" data-graph-tooltip hidden></div>
        <div class="graph-card" data-graph-card hidden></div>
        <div class="graph-hint">滚轮缩放 · 拖拽平移 · 单击节点 · 双击聚焦 · 徽标展开/折叠分支</div>
      </div>`;
  }

  private buildLegend(): void {
    const rowsHost = this.legendEl.querySelector<HTMLElement>('[data-legend-rows]')!;
    for (const type of RELATION_TYPE_ORDER) {
      const meta = RELATION_TYPES[type];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'legend-row';
      btn.dataset.action = 'toggle-type';
      btn.dataset.id = type;
      btn.setAttribute('aria-pressed', 'true');
      btn.title = meta.description;
      btn.innerHTML = `
        <span class="legend-swatch ${meta.directed ? 'is-directed' : ''}" data-legend-swatch="${type}"
              style="color:${meta.colorLight}; border-top-style:${meta.dash.length ? 'dashed' : 'solid'}; ${meta.dash.length ? `border-top-width:3px;` : ''}"></span>
        <span class="legend-label">${escapeHtml(meta.label)}</span>
        <span class="legend-count" data-legend-count="${type}">0</span>`;
      rowsHost.appendChild(btn);
      this.legendCountEls.set(type, btn.querySelector<HTMLElement>(`[data-legend-count="${type}"]`)!);
    }
  }

  private refreshLegendPressed(): void {
    for (const type of RELATION_TYPE_ORDER) {
      const btn = this.legendEl.querySelector<HTMLButtonElement>(`.legend-row[data-id="${type}"]`);
      btn?.setAttribute('aria-pressed', String(!this.hiddenTypes.has(type)));
    }
  }

  private refreshLegendColors(): void {
    const dark = document.documentElement.dataset.theme === 'dark';
    for (const type of RELATION_TYPE_ORDER) {
      const swatch = this.legendEl.querySelector<HTMLElement>(`[data-legend-swatch="${type}"]`);
      if (swatch) swatch.style.color = dark ? RELATION_TYPES[type].colorDark : RELATION_TYPES[type].colorLight;
    }
    for (const [key, meta] of Object.entries(STATUS_META)) {
      const dot = this.legendEl.querySelector<HTMLElement>(`[data-status-dot="${key}"]`);
      if (dot) dot.style.background = dark ? meta.colorDark : meta.colorLight;
    }
  }

  private updateLegendCounts(view?: GraphViewData): void {
    const counts = new Map<RelationTypeId, number>();
    if (view) {
      for (const e of view.edges) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    } else {
      for (const e of this.allEdges) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    }
    for (const [type, el] of this.legendCountEls) {
      el.textContent = String(counts.get(type) ?? 0);
    }
  }

  private updateHeader(): void {
    const r = this.deps.dataset.index.get(this.focusId);
    this.focusNameEl.textContent = r?.name ?? this.focusId;
    this.focusIdEl.textContent = this.focusId;
  }

  private setStatus(text: string, busy: boolean): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('is-busy', busy);
  }

  private showCard(id: string): void {
    const r: CalibrationRecord | undefined = this.deps.dataset.index.get(id);
    if (!r) return;
    const st = STATUS_META[r.status];
    this.cardEl.hidden = false;
    this.cardEl.innerHTML = `
      <div class="graph-card-head">
        <div style="min-width:0">
          <p class="graph-card-name">${escapeHtml(r.name)}</p>
          <code class="graph-card-id">${escapeHtml(r.id)}</code>
          <span class="status-chip status-${r.status}" style="margin-left:8px">${st.label}</span>
        </div>
        <button type="button" class="graph-card-close" data-action="graph-card-close" aria-label="关闭节点卡片">×</button>
      </div>
      <div class="graph-card-meta">
        ${escapeHtml(r.instrumentId)} · ${escapeHtml(r.batchId)}<br/>
        ${escapeHtml(r.organization)} · ${escapeHtml(r.calibratedAt)}
      </div>
      <div class="graph-card-actions">
        <button type="button" class="primary-btn" data-action="graph-focus" data-id="${escapeHtml(id)}">聚焦此节点</button>
        <button type="button" class="ghost-btn" data-action="graph-cross" data-id="${escapeHtml(id)}">在摘要中定位</button>
      </div>`;
  }

  private showError(message: string): void {
    const err = document.createElement('div');
    err.className = 'graph-error';
    err.dataset.graphError = 'true';
    err.innerHTML = `<strong>关系图加载失败</strong><span>${escapeHtml(message)}</span>
      <button type="button" class="ghost-btn" data-action="close-graph">返回摘要</button>`;
    this.root.querySelector('[data-graph-stage]')?.appendChild(err);
    this.setStatus('加载失败', false);
    this.deps.onToast(`关系图加载失败：${message}`);
  }
}
