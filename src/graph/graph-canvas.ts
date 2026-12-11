// Canvas 关系图渲染器：只负责绘制与指针交互，不做遍历/布局（那是 Worker 的事）。
// 渲染完全按需：状态/相机/悬停变化才调度一帧 rAF；静止时没有任何动画循环，
// 因此关闭图形后不存在遗留 RAF 开销。折叠徽标用 HTML 覆盖按钮实现，保证可点击与可访问。

import type { CalibrationRecord } from '../core/types';
import { RELATION_TYPES, STATUS_META, relationColor } from '../core/relations';
import { perf } from '../core/perf';
import type { CameraState } from '../core/state';
import type { GraphViewData, LayoutNode } from './protocol';
import { escapeHtml } from '../summary/virtual-list';

export interface CanvasCallbacks {
  onNodeClick: (id: string | null) => void;
  onBadgeClick: (id: string) => void;
  onNodeDoubleClick: (id: string) => void;
  onCameraSettle: (cam: CameraState) => void;
}

interface RenderNode extends LayoutNode {
  radius: number;
}

interface ThemeColors {
  surface: string;
  grid: string;
  nodeFill: string;
  ink: string;
  muted: string;
  ring: string;
}

const THEME_COLORS: Record<'light' | 'dark', ThemeColors> = {
  light: {
    surface: '#fcfcfb',
    grid: 'rgba(11,11,11,0.055)',
    nodeFill: '#ffffff',
    ink: '#0b0b0b',
    muted: '#52514e',
    ring: '#0b0b0b',
  },
  dark: {
    surface: '#1a1a19',
    grid: 'rgba(255,255,255,0.06)',
    nodeFill: '#262623',
    ink: '#f0efec',
    muted: '#c3c2b7',
    ring: '#f0efec',
  },
};

function nodeRadius(n: LayoutNode): number {
  return 7 + Math.min(n.degree, 24) * 0.22;
}

export class GraphCanvas {
  private readonly canvas: HTMLCanvasElement;
  private readonly overlay: HTMLDivElement;
  private readonly tooltip: HTMLDivElement;
  private readonly cb: CanvasCallbacks;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly resizeObserver: ResizeObserver;

  private view: GraphViewData | null = null;
  private nodesById = new Map<string, RenderNode>();
  private records: ReadonlyMap<string, CalibrationRecord> | null = null;
  private dark = false;
  private expanded = new Set<string>();
  private camera: CameraState = { x: 0, y: 0, k: 1 };
  private selectedId: string | null = null;
  private hoverId: string | null = null;
  private focusId: string | null = null;

  private rafId: number | null = null;
  private dpr = 1;
  private destroyed = false;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;

  private drag: {
    pointerId: number;
    startX: number;
    startY: number;
    camX: number;
    camY: number;
    moved: boolean;
  } | null = null;

  private readonly badgeButtons = new Map<string, HTMLButtonElement>();

  constructor(
    canvas: HTMLCanvasElement,
    overlay: HTMLDivElement,
    tooltip: HTMLDivElement,
    cb: CanvasCallbacks,
  ) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.tooltip = tooltip;
    this.cb = cb;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('当前浏览器不支持 Canvas 2D');
    this.ctx = ctx;

    this.resizeObserver = new ResizeObserver(() => this.scheduleRender());
    this.resizeObserver.observe(canvas);

    canvas.addEventListener('pointerdown', this.handlePointerDown);
    canvas.addEventListener('pointermove', this.handlePointerMove);
    canvas.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('pointercancel', this.handlePointerCancel);
    canvas.addEventListener('pointerleave', this.handlePointerLeave);
    canvas.addEventListener('dblclick', this.handleDblClick);
    canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    overlay.addEventListener('click', this.handleOverlayClick);

    this.scheduleRender();
  }

  setData(view: GraphViewData, records: ReadonlyMap<string, CalibrationRecord>): void {
    this.view = view;
    this.records = records;
    this.focusId = view.focusId;
    this.nodesById = new Map(view.nodes.map((n) => [n.id, { ...n, radius: nodeRadius(n) }]));
    this.syncBadges();
    this.scheduleRender();
  }

  setTheme(dark: boolean): void {
    this.dark = dark;
    this.scheduleRender();
  }

  setExpanded(ids: Iterable<string>): void {
    this.expanded = new Set(ids);
    this.syncBadges();
    this.scheduleRender();
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    this.scheduleRender();
  }

  getCamera(): CameraState {
    return { ...this.camera };
  }

  setCamera(cam: CameraState): void {
    this.camera = { ...cam };
    this.scheduleRender();
  }

  zoomBy(factor: number): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.zoomAt(w / 2, h / 2, factor);
    this.emitSettleSoon();
  }

  fitView(): void {
    if (!this.view || this.view.nodes.length === 0) {
      this.camera = { x: this.canvas.clientWidth / 2, y: this.canvas.clientHeight / 2, k: 1 };
      this.scheduleRender();
      return;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of this.view.nodes) {
      const r = nodeRadius(n);
      minX = Math.min(minX, n.x - r);
      maxX = Math.max(maxX, n.x + r);
      minY = Math.min(minY, n.y - r);
      maxY = Math.max(maxY, n.y + r);
    }
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 600;
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const k = Math.max(0.2, Math.min(1.8, Math.min((w - 110) / bw, (h - 110) / bh)));
    this.camera = {
      k,
      x: w / 2 - ((minX + maxX) / 2) * k,
      y: h / 2 - ((minY + maxY) / 2) * k,
    };
    this.scheduleRender();
    this.emitSettleSoon();
  }

  /** 测试/探针：返回某节点相对浏览器视口的中心坐标 */
  nodeClientPos(id: string): { x: number; y: number } | null {
    const n = this.nodesById.get(id);
    if (!n) return null;
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: rect.left + n.x * this.camera.k + this.camera.x,
      y: rect.top + n.y * this.camera.k + this.camera.y,
    };
  }

  /** 测试/探针：当前可见节点数 */
  visibleNodeCount(): number {
    return this.nodesById.size;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.canvas.removeEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.removeEventListener('dblclick', this.handleDblClick);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.overlay.removeEventListener('click', this.handleOverlayClick);
    for (const btn of this.badgeButtons.values()) btn.remove();
    this.badgeButtons.clear();
    this.tooltip.hidden = true;
  }

  // ---------------- 坐标变换 ----------------

  private toScreenX(wx: number): number {
    return wx * this.camera.k + this.camera.x;
  }
  private toScreenY(wy: number): number {
    return wy * this.camera.k + this.camera.y;
  }
  private toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return { x: (sx - this.camera.x) / this.camera.k, y: (sy - this.camera.y) / this.camera.k };
  }

  private zoomAt(sx: number, sy: number, factor: number): void {
    const wx = (sx - this.camera.x) / this.camera.k;
    const wy = (sy - this.camera.y) / this.camera.k;
    const k = Math.max(0.15, Math.min(4, this.camera.k * factor));
    this.camera.k = k;
    this.camera.x = sx - wx * k;
    this.camera.y = sy - wy * k;
  }

  private emitSettleSoon(): void {
    if (this.settleTimer !== null) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      this.cb.onCameraSettle({ ...this.camera });
    }, 250);
  }

  // ---------------- 指针交互 ----------------

  private handlePointerDown = (ev: PointerEvent): void => {
    if (ev.button !== 0 && ev.button !== 1) return;
    this.canvas.setPointerCapture?.(ev.pointerId);
    this.drag = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      camX: this.camera.x,
      camY: this.camera.y,
      moved: false,
    };
  };

  private handlePointerMove = (ev: PointerEvent): void => {
    if (this.drag && this.drag.pointerId === ev.pointerId) {
      const dx = ev.clientX - this.drag.startX;
      const dy = ev.clientY - this.drag.startY;
      if (Math.hypot(dx, dy) > 4) this.drag.moved = true;
      if (this.drag.moved) {
        this.camera.x = this.drag.camX + dx;
        this.camera.y = this.drag.camY + dy;
        this.hideTooltip();
        this.scheduleRender();
      }
      return;
    }
    const world = this.toWorld(ev.clientX, ev.clientY);
    const hit = this.hitTest(world.x, world.y);
    if (hit !== this.hoverId) {
      this.hoverId = hit;
      this.canvas.style.cursor = hit ? 'pointer' : 'grab';
      this.scheduleRender();
    }
    if (hit) this.showTooltip(hit, ev.clientX, ev.clientY);
    else this.hideTooltip();
  };

  private handlePointerUp = (ev: PointerEvent): void => {
    const drag = this.drag;
    this.drag = null;
    try {
      this.canvas.releasePointerCapture?.(ev.pointerId);
    } catch {
      /* ignore */
    }
    if (!drag) return;
    if (!drag.moved && ev.button === 0) {
      const world = this.toWorld(ev.clientX, ev.clientY);
      const hit = this.hitTest(world.x, world.y);
      this.cb.onNodeClick(hit);
    } else if (drag.moved) {
      this.cb.onCameraSettle({ ...this.camera });
    }
  };

  private handlePointerCancel = (): void => {
    this.drag = null;
    this.hideTooltip();
  };

  private handlePointerLeave = (): void => {
    if (!this.drag) {
      this.hoverId = null;
      this.hideTooltip();
      this.scheduleRender();
    }
  };

  private handleDblClick = (ev: MouseEvent): void => {
    const world = this.toWorld(ev.clientX, ev.clientY);
    const hit = this.hitTest(world.x, world.y);
    if (hit) this.cb.onNodeDoubleClick(hit);
  };

  private handleWheel = (ev: WheelEvent): void => {
    ev.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;
    const factor = Math.exp(-ev.deltaY * 0.0012);
    this.zoomAt(sx, sy, factor);
    this.scheduleRender();
    this.emitSettleSoon();
  };

  private handleOverlayClick = (ev: MouseEvent): void => {
    const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-badge-id]');
    if (!btn) return;
    ev.stopPropagation();
    this.cb.onBadgeClick(btn.dataset.badgeId ?? '');
  };

  private hitTest(wx: number, wy: number): string | null {
    let best: string | null = null;
    let bestDist = Infinity;
    for (const n of this.nodesById.values()) {
      const dx = wx - n.x;
      const dy = wy - n.y;
      const reach = n.radius + 7 / this.camera.k; // 屏幕热区约 7px
      const d2 = dx * dx + dy * dy;
      if (d2 <= reach * reach) {
        const d = Math.sqrt(d2);
        if (d < bestDist) {
          bestDist = d;
          best = n.id;
        }
      }
    }
    return best;
  }

  // ---------------- 工具提示 ----------------

  private showTooltip(id: string, clientX: number, clientY: number): void {
    const r = this.records?.get(id);
    const n = this.nodesById.get(id);
    if (!r || !n) return;
    const st = STATUS_META[r.status];
    const typeHint = n.hiddenNeighbors > 0
      ? ` · ${n.hiddenNeighbors} 个邻居未展开`
      : '';
    this.tooltip.innerHTML = `
      <div class="tt-title">${escapeHtml(r.name)}</div>
      <div class="tt-id">${escapeHtml(r.id)} <span class="tt-status status-${r.status}">${st.label}</span></div>
      <div class="tt-meta">${escapeHtml(r.instrumentId)} · ${escapeHtml(r.batchId)}</div>
      <div class="tt-meta">关系度 ${n.degree}${typeHint}</div>`;
    this.tooltip.hidden = false;
    const stageRect = this.canvas.parentElement?.getBoundingClientRect();
    if (stageRect) {
      const x = Math.min(clientX - stageRect.left + 14, stageRect.width - 230);
      const y = Math.min(clientY - stageRect.top + 14, stageRect.height - 110);
      this.tooltip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
    }
  }

  private hideTooltip(): void {
    this.tooltip.hidden = true;
  }

  // ---------------- 折叠徽标覆盖层 ----------------

  private syncBadges(): void {
    if (this.destroyed) return;
    const alive = new Set<string>();
    if (this.view) {
      for (const n of this.view.nodes) {
        const isExpanded = this.expanded.has(n.id);
        if (isExpanded || n.hiddenNeighbors > 0) {
          alive.add(n.id);
          let btn = this.badgeButtons.get(n.id);
          if (!btn) {
            btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'graph-badge';
            btn.dataset.badgeId = n.id;
            this.overlay.appendChild(btn);
            this.badgeButtons.set(n.id, btn);
          }
          btn.classList.toggle('is-expanded', isExpanded);
          btn.textContent = isExpanded ? '−' : `+${n.hiddenNeighbors}`;
          btn.setAttribute('aria-pressed', String(isExpanded));
          btn.setAttribute(
            'aria-label',
            isExpanded
              ? `折叠 ${n.id} 的关系分支`
              : `展开 ${n.id} 的 ${n.hiddenNeighbors} 个未显示邻居`,
          );
          btn.title = isExpanded ? '折叠该分支' : `展开 ${n.hiddenNeighbors} 个邻居`;
        }
      }
    }
    for (const [id, btn] of this.badgeButtons) {
      if (!alive.has(id)) {
        btn.remove();
        this.badgeButtons.delete(id);
      }
    }
    this.positionBadges();
  }

  private positionBadges(): void {
    if (this.badgeButtons.size === 0) return;
    for (const [id, btn] of this.badgeButtons) {
      const n = this.nodesById.get(id);
      if (!n) continue;
      const sx = this.toScreenX(n.x) + n.radius * this.camera.k + 2;
      const sy = this.toScreenY(n.y) + n.radius * this.camera.k + 2;
      btn.style.transform = `translate(${sx}px, ${sy}px)`;
    }
  }

  // ---------------- 绘制 ----------------

  private scheduleRender(): void {
    if (this.destroyed || this.rafId !== null) return;
    perf.counters.rafScheduled++;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      perf.counters.rafExecuted++;
      this.draw();
      this.positionBadges();
    });
  }

  private draw(): void {
    const canvas = this.canvas;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (w === 0 || h === 0) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    const bw = Math.round(w * this.dpr);
    const bh = Math.round(h * this.dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = this.ctx;
    const theme = this.dark ? THEME_COLORS.dark : THEME_COLORS.light;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = theme.surface;
    ctx.fillRect(0, 0, w, h);

    this.drawGrid(ctx, w, h, theme.grid);
    if (!this.view) return;

    const highlightId = this.hoverId ?? this.selectedId ?? null;
    this.drawEdges(ctx, theme, highlightId);
    this.drawNodes(ctx, theme);
    this.drawLabels(ctx, theme);
  }

  private drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number, color: string): void {
    const gap = 30;
    const ox = ((this.camera.x % gap) + gap) % gap;
    const oy = ((this.camera.y % gap) + gap) % gap;
    ctx.fillStyle = color;
    for (let x = ox; x < w; x += gap) {
      for (let y = oy; y < h; y += gap) {
        ctx.fillRect(x, y, 1.4, 1.4);
      }
    }
  }

  private edgeEndpoints(edge: { source: string; target: string }) {
    const a = this.nodesById.get(edge.source);
    const b = this.nodesById.get(edge.target);
    if (!a || !b) return null;
    return { a, b };
  }

  private drawEdges(
    ctx: CanvasRenderingContext2D,
    theme: { ink: string },
    highlightId: string | null,
  ): void {
    if (!this.view) return;
    ctx.lineCap = 'round';
    for (const edge of this.view.edges) {
      const ep = this.edgeEndpoints(edge);
      if (!ep) continue;
      const { a, b } = ep;
      const x1 = this.toScreenX(a.x);
      const y1 = this.toScreenY(a.y);
      const x2 = this.toScreenX(b.x);
      const y2 = this.toScreenY(b.y);
      const meta = RELATION_TYPES[edge.type];
      const color = relationColor(edge.type, this.dark);
      const incident = highlightId === edge.source || highlightId === edge.target;
      const focusIncident = this.focusId === edge.source || this.focusId === edge.target;
      let alpha = 0.38;
      let width = 1.5;
      if (focusIncident) {
        alpha = 0.62;
        width = 1.9;
      }
      if (incident) {
        alpha = 0.95;
        width = 2.7;
      }
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(meta.dash.length > 0 ? meta.dash.map((d) => d * Math.max(0.8, this.camera.k)) : []);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      if (meta.directed) {
        this.drawArrowHead(ctx, x1, y1, x2, y2, b.radius * this.camera.k + 3, color, alpha);
      }
    }
    void theme;
  }

  private drawArrowHead(
    ctx: CanvasRenderingContext2D,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    shrink: number,
    color: string,
    alpha: number,
  ): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const tx = x2 - ux * shrink;
    const ty = y2 - uy * shrink;
    const size = 7;
    const px = -uy;
    const py = ux;
    ctx.save();
    ctx.globalAlpha = Math.min(1, alpha + 0.25);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(tx + ux * size, ty + uy * size);
    ctx.lineTo(tx + px * size * 0.55, ty + py * size * 0.55);
    ctx.lineTo(tx - px * size * 0.55, ty - py * size * 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawNodes(ctx: CanvasRenderingContext2D, theme: ThemeColors): void {
    for (const n of this.nodesById.values()) {
      const sx = this.toScreenX(n.x);
      const sy = this.toScreenY(n.y);
      const r = Math.max(3.5, n.radius * this.camera.k);
      const record = this.records?.get(n.id);
      const statusColor = record ? STATUS_META[record.status].colorLight : theme.muted;
      const statusDark = record ? STATUS_META[record.status].colorDark : theme.muted;
      const stroke = this.dark ? statusDark : statusColor;

      // 焦点外环
      if (n.id === this.focusId) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = theme.ring;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // 选中环
      if (n.id === this.selectedId && n.id !== this.focusId) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = this.dark ? '#9085e9' : '#6250d6';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      if (n.id === this.hoverId) {
        ctx.beginPath();
        ctx.arc(sx, sy, r + 3, 0, Math.PI * 2);
        ctx.strokeStyle = theme.ring;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = theme.nodeFill;
      ctx.fill();
      ctx.lineWidth = n.id === this.hoverId ? 3 : 2;
      ctx.strokeStyle = stroke;
      ctx.stroke();

      // 焦点节点中心实心点，强化“当前追查对象”
      if (n.id === this.focusId && r >= 6) {
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(2.2, r * 0.32), 0, Math.PI * 2);
        ctx.fillStyle = stroke;
        ctx.fill();
      }
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, theme: ThemeColors): void {
    ctx.textAlign = 'center';
    for (const n of this.nodesById.values()) {
      const isKey = n.id === this.focusId || n.id === this.hoverId || n.id === this.selectedId;
      const showAll = this.camera.k >= 1.15;
      if (!isKey && !showAll) continue;
      const record = this.records?.get(n.id);
      const label = record?.name ?? n.id;
      const maxChars = isKey ? 18 : 11;
      const text = label.length > maxChars ? `${label.slice(0, maxChars)}…` : label;
      const fontSize = isKey ? 12.5 : 10.5;
      const sx = this.toScreenX(n.x);
      const sy = this.toScreenY(n.y);
      const r = Math.max(3.5, n.radius * this.camera.k);

      // 名称在节点上方
      ctx.font = `${isKey ? 700 : 500} ${fontSize}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = theme.surface;
      ctx.globalAlpha = isKey ? 1 : 0.85;
      const nameY = sy - r - 8;
      ctx.strokeText(text, sx, nameY);
      ctx.fillStyle = isKey ? theme.ink : theme.muted;
      ctx.fillText(text, sx, nameY);

      // 关键节点的稳定标识在节点下方，避免压在圆上
      if (isKey) {
        ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.textBaseline = 'top';
        ctx.lineWidth = 3;
        const idY = sy + r + 7;
        ctx.strokeText(n.id, sx, idY);
        ctx.fillStyle = theme.muted;
        ctx.fillText(n.id, sx, idY);
      }
      ctx.globalAlpha = 1;
    }
  }
}
