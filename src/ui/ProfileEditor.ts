import type { ProfilePoint } from '../core/types';
import type { ValidationResult } from '../core/validate';

export interface EditorCallbacks {
  onProfileChange: (points: ProfilePoint[]) => void;
  onSelectionChange: (index: number | null) => void;
}

const AXIS_EPS = 1e-7;

/**
 * 二维剖面编辑器（Canvas 2D）。
 * 模型坐标：r 向右、y 向上；r=0 即旋转轴。屏幕坐标：x 向右、y 向下。
 */
export class ProfileEditor {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private points: ProfilePoint[] = [];
  private validation: ValidationResult | null = null;
  private selected: number | null = null;
  private hover: number | null = null;
  private callbacks: EditorCallbacks;

  // 视图变换（模型 -> 屏幕像素）
  private scale = 140;
  private originX = 70;
  private originY = 0;
  private dragging: number | null = null;
  private dpr = Math.min(window.devicePixelRatio || 1, 2);

  constructor(canvas: HTMLCanvasElement, callbacks: EditorCallbacks) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.callbacks = callbacks;
    this.resize();
    this.bindEvents();
  }

  setProfile(points: ProfilePoint[]): void {
    this.points = points.map((p) => ({ ...p }));
    this.fitView();
    this.draw();
  }

  setValidation(result: ValidationResult): void {
    this.validation = result;
    this.draw();
  }

  setSelected(index: number | null): void {
    this.selected = index;
    this.draw();
  }

  getSelected(): number | null {
    return this.selected;
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.originY = rect.height - 40;
    this.draw();
  }

  /** 让当前剖面完整落在画布内，留 30px 边距。 */
  fitView(): void {
    const rect = this.canvas.getBoundingClientRect();
    if (this.points.length === 0) return;
    const maxR = Math.max(...this.points.map((p) => p.r), 0.5);
    const maxY = Math.max(...this.points.map((p) => p.y), 0.5);
    const minY = Math.min(...this.points.map((p) => p.y), 0);
    const sx = (rect.width - 100) / (maxR + 0.2);
    const sy = (rect.height - 80) / (maxY - minY + 0.3);
    this.scale = Math.max(20, Math.min(sx, sy));
    this.originX = 70;
    this.originY = rect.height - 40 + minY * this.scale;
    this.draw();
  }

  // ---- 坐标换算 ----
  /** 模型坐标 (r, y) -> 画布像素坐标，公开以便测试与外部对齐拾取。 */
  toScreen(r: number, y: number): [number, number] {
    return [this.originX + r * this.scale, this.originY - y * this.scale];
  }

  private toModel(sx: number, sy: number): [number, number] {
    return [(sx - this.originX) / this.scale, (this.originY - sy) / this.scale];
  }

  private hitTest(sx: number, sy: number): number | null {
    for (let i = this.points.length - 1; i >= 0; i--) {
      const [px, py] = this.toScreen(this.points[i].r, this.points[i].y);
      if (Math.hypot(px - sx, py - sy) <= 7) return i;
    }
    return null;
  }

  /** 命中哪条边，用于双击加点。 */
  private hitEdge(sx: number, sy: number): number | null {
    const n = this.points.length;
    for (let i = 0; i < n; i++) {
      const a = this.points[i];
      const b = this.points[(i + 1) % n];
      const [ax, ay] = this.toScreen(a.r, a.y);
      const [bx, by] = this.toScreen(b.r, b.y);
      if (distToSegment(sx, sy, ax, ay, bx, by) < 6) return i;
    }
    return null;
  }

  // ---- 事件 ----
  private bindEvents(): void {
    this.canvas.addEventListener('pointerdown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = this.hitTest(x, y);
      if (hit !== null) {
        this.dragging = hit;
        this.selected = hit;
        this.canvas.setPointerCapture(e.pointerId);
        this.callbacks.onSelectionChange(hit);
        this.draw();
      } else {
        this.selected = null;
        this.callbacks.onSelectionChange(null);
        this.draw();
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      this.hover = this.hitTest(x, y);
      this.canvas.style.cursor = this.hover !== null ? 'grab' : 'default';

      if (this.dragging === null) {
        this.draw();
        return;
      }
      const [r, yy] = this.toModel(x, y);
      const p = this.points[this.dragging];
      p.r = Math.max(0, r); // 不允许越过旋转轴（负半径由校验兜底提示）
      p.y = yy;
      this.callbacks.onProfileChange(this.points.map((q) => ({ ...q })));
      this.draw();
    });

    const endDrag = (e: PointerEvent) => {
      if (this.dragging !== null) {
        this.dragging = null;
        try {
          this.canvas.releasePointerCapture(e.pointerId);
        } catch {
          /* 指针可能已释放 */
        }
      }
    };
    this.canvas.addEventListener('pointerup', endDrag);
    this.canvas.addEventListener('pointercancel', endDrag);

    this.canvas.addEventListener('dblclick', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const pointHit = this.hitTest(x, y);
      if (pointHit !== null) {
        // 双击点：删除（至少保留 3 个点）。
        if (this.points.length > 3) this.deletePoint(pointHit);
        return;
      }
      const edge = this.hitEdge(x, y);
      if (edge !== null) {
        const [r, yy] = this.toModel(x, y);
        const insertAt = (edge + 1) % this.points.length;
        this.points.splice(insertAt, 0, { r: Math.max(0, r), y: yy });
        this.selected = insertAt;
        this.callbacks.onSelectionChange(insertAt);
        this.emitChange();
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      this.scale = Math.max(20, Math.min(800, this.scale * factor));
      this.draw();
    }, { passive: false });
  }

  deletePoint(index: number): void {
    if (this.points.length <= 3) return;
    this.points.splice(index, 1);
    this.selected = null;
    this.callbacks.onSelectionChange(null);
    this.emitChange();
  }

  /** 切换选中点的硬折角标记。 */
  toggleSharp(): void {
    if (this.selected === null) return;
    const p = this.points[this.selected];
    p.sharp = !p.sharp;
    this.emitChange();
  }

  isSelectedSharp(): boolean {
    return this.selected !== null && !!this.points[this.selected]?.sharp;
  }

  private emitChange(): void {
    this.callbacks.onProfileChange(this.points.map((p) => ({ ...p })));
    this.draw();
  }

  // ---- 绘制 ----
  draw(): void {
    const rect = this.canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    this.drawGrid(w, h);
    this.drawAxis(h);
    if (this.points.length === 0) return;

    this.drawProfileFill();
    this.drawEdges();
    this.drawPoints();
  }

  private drawGrid(w: number, h: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(120, 130, 150, 0.18)';
    ctx.lineWidth = 1;
    const step = this.scale * 0.5;
    for (let x = this.originX % step; x < w; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = this.originY % step; y < h; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawAxis(h: number): void {
    const ctx = this.ctx;
    const [ax] = this.toScreen(0, 0);
    ctx.save();
    ctx.strokeStyle = '#5b8def';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(ax, 0);
    ctx.lineTo(ax, h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#5b8def';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText('旋转轴 r = 0', ax + 6, 16);
    ctx.restore();
  }

  private drawProfileFill(): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    this.points.forEach((p, i) => {
      const [x, y] = this.toScreen(p.r, p.y);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(91, 141, 239, 0.10)';
    ctx.fill();
    ctx.restore();
  }

  private drawEdges(): void {
    const ctx = this.ctx;
    const n = this.points.length;
    const bad = this.validation?.badEdges ?? new Set<number>();
    for (let i = 0; i < n; i++) {
      const a = this.points[i];
      const b = this.points[(i + 1) % n];
      const [ax, ay] = this.toScreen(a.r, a.y);
      const [bx, by] = this.toScreen(b.r, b.y);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      if (bad.has(i)) {
        ctx.strokeStyle = '#e5484d';
        ctx.lineWidth = 3;
        ctx.setLineDash([7, 4]);
      } else {
        ctx.strokeStyle = '#2f6fe0';
        ctx.lineWidth = 2;
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  private drawPoints(): void {
    const ctx = this.ctx;
    this.points.forEach((p, i) => {
      const [x, y] = this.toScreen(p.r, p.y);
      const onAxis = p.r <= AXIS_EPS;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, i === this.selected ? 7 : i === this.hover ? 6 : 5, 0, Math.PI * 2);
      if (p.sharp) {
        // 硬折角点用方形菱形表示。
        ctx.rect(x - 5, y - 5, 10, 10);
      }
      ctx.fillStyle = onAxis ? '#f5a524' : p.sharp ? '#9b6dff' : '#ffffff';
      ctx.fill();
      ctx.lineWidth = i === this.selected ? 3 : 2;
      ctx.strokeStyle = i === this.selected ? '#ff8a00' : '#2f6fe0';
      ctx.stroke();
      // 点编号：二维与三维共用同一索引，便于对照。
      ctx.fillStyle = '#1d2636';
      ctx.font = 'bold 11px system-ui, sans-serif';
      ctx.fillText(String(i), x + 8, y - 7);
      if (onAxis) {
        ctx.fillStyle = '#b06b00';
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText('零半径', x + 8, y + 14);
      }
      ctx.restore();
    });
  }
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
