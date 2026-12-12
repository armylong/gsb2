// 平面图（Canvas）：两条测线骨架、缺测缺口、交点、当前选点。
// 命中规则：点击只投影到当前选定测线，另一测线的点再近也不替换。
import type { ResolvedPoint } from './coordinator';
import type { DataStore } from './dataStore';

const COLORS = {
  lineOther: '#9aa7b8',
  lineActive: '#1f6feb',
  missing: '#d1242f',
  crossing: '#bf3989',
  marker: '#f2cc60',
  markerMissing: '#ff7b72',
  grid: '#21262d',
};

export class MapView {
  private ctx: CanvasRenderingContext2D;
  private scale = 1;
  private ox = 0;
  private oy = 0;
  private bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };
  private drag: { x: number; y: number; ox: number; oy: number } | null = null;
  private lastPoint: ResolvedPoint | null = null;
  private didInitialFit = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private store: DataStore,
    private getActiveLine: () => number,
    private onPick: (worldX: number, worldY: number) => void,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.computeBounds();
    this.fit();
    canvas.addEventListener('click', (e) => {
      const { x, y } = this.toWorld(e);
      this.onPick(x, y);
    });
    canvas.addEventListener('pointerdown', (e) => {
      this.drag = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      this.ox = this.drag.ox + (e.clientX - this.drag.x);
      this.oy = this.drag.oy + (e.clientY - this.drag.y);
    });
    canvas.addEventListener('pointerup', () => (this.drag = null));
    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const before = this.toWorld(e);
        this.scale *= e.deltaY < 0 ? 1.15 : 1 / 1.15;
        const after = this.toWorld(e);
        this.ox += (after.x - before.x) * this.scale;
        this.oy += (after.y - before.y) * this.scale;
      },
      { passive: false },
    );
    new ResizeObserver(() => {
      // 构造时画布可能还没有真实尺寸，首次拿到非零尺寸必须重新拟合坐标系
      if (!this.didInitialFit && canvas.clientWidth > 0) {
        this.didInitialFit = true;
        this.fit();
      }
      this.draw(this.lastPoint);
    }).observe(canvas);
  }

  private computeBounds(): void {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const line of this.store.manifest.lines) {
      for (const [x, y] of line.vertices) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    const padX = (maxX - minX) * 0.05;
    const padY = (maxY - minY) * 0.05;
    this.bounds = { minX: minX - padX, minY: minY - padY, maxX: maxX + padX, maxY: maxY + padY };
  }

  fit(): void {
    const w = this.canvas.clientWidth || 800;
    const h = this.canvas.clientHeight || 400;
    const bw = this.bounds.maxX - this.bounds.minX;
    const bh = this.bounds.maxY - this.bounds.minY;
    this.scale = Math.min(w / bw, h / bh) * 0.95;
    this.ox = (w - bw * this.scale) / 2 - this.bounds.minX * this.scale;
    this.oy = (h - bh * this.scale) / 2 + this.bounds.maxY * this.scale;
  }

  private toScreenX(x: number): number {
    return x * this.scale + this.ox;
  }
  private toScreenY(y: number): number {
    return -y * this.scale + this.oy;
  }

  private toWorld(e: MouseEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    return { x: (sx - this.ox) / this.scale, y: -(sy - this.oy) / this.scale };
  }

  /** 屏幕像素 → 世界米，供点击容差使用 */
  screenToWorldPixels(px: number): number {
    return px / this.scale;
  }

  /** 测试辅助：世界坐标 → canvas CSS 像素坐标 */
  screenOfWorld(x: number, y: number): { x: number; y: number } {
    return { x: this.toScreenX(x), y: this.toScreenY(y) };
  }

  /** 测试辅助：canvas CSS 像素 → 世界坐标（与 click 处理器同路径） */
  worldOfScreen(sx: number, sy: number): { x: number; y: number } {
    return { x: (sx - this.ox) / this.scale, y: -(sy - this.oy) / this.scale };
  }

  draw(point: ResolvedPoint | null): void {
    this.lastPoint = point;
    const canvas = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.drawGrid(w, h);

    const active = this.getActiveLine();
    for (let l = 0; l < this.store.manifest.lines.length; l++) {
      this.drawSkeleton(l, l === active);
    }
    this.drawCrossing();
    if (point) this.drawMarker(point);
  }

  private drawGrid(w: number, h: number): void {
    const ctx = this.ctx;
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const step = 50;
    for (let x = 0; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 0; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  }

  private drawSkeleton(line: number, active: boolean): void {
    const ctx = this.ctx;
    const skel = this.store.skeleton[line];
    const n = skel.length / 3;
    ctx.lineWidth = active ? 2.5 : 1.5;
    ctx.strokeStyle = active ? COLORS.lineActive : COLORS.lineOther;
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const x = this.toScreenX(skel[i * 3]);
      const y = this.toScreenY(skel[i * 3 + 1]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // 缺测段：s 存为负值，红色虚线叠加
    ctx.strokeStyle = COLORS.missing;
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    let gapOpen = false;
    for (let i = 0; i < n; i++) {
      const missing = skel[i * 3 + 2] < 0;
      const x = this.toScreenX(skel[i * 3]);
      const y = this.toScreenY(skel[i * 3 + 1]);
      if (missing) {
        if (!gapOpen) {
          ctx.moveTo(x, y);
          gapOpen = true;
        } else {
          ctx.lineTo(x, y);
        }
      } else {
        gapOpen = false;
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    const first = this.store.manifest.lines[line].vertices[0];
    ctx.fillStyle = active ? COLORS.lineActive : COLORS.lineOther;
    ctx.font = '12px ui-sans-serif, system-ui';
    ctx.fillText(
      this.store.manifest.lines[line].name,
      this.toScreenX(first[0]),
      this.toScreenY(first[1]) - 8,
    );
  }

  private drawCrossing(): void {
    const c = this.store.manifest.crossing;
    const ctx = this.ctx;
    const x = this.toScreenX(c.x);
    const y = this.toScreenY(c.y);
    ctx.strokeStyle = COLORS.crossing;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = COLORS.crossing;
    ctx.font = '11px ui-sans-serif, system-ui';
    ctx.fillText('测线交点', x + 10, y - 8);
  }

  private drawMarker(point: ResolvedPoint): void {
    const ctx = this.ctx;
    const x = this.toScreenX(point.x);
    const y = this.toScreenY(point.y);
    const color = point.segmentAvailable ? COLORS.marker : COLORS.markerMissing;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, point.segmentAvailable ? 6 : 7, 0, Math.PI * 2);
    ctx.stroke();
    if (!point.segmentAvailable) {
      ctx.beginPath();
      ctx.moveTo(x - 5, y - 5);
      ctx.lineTo(x + 5, y + 5);
      ctx.moveTo(x + 5, y - 5);
      ctx.lineTo(x - 5, y + 5);
      ctx.stroke();
    }
    ctx.font = '11px ui-sans-serif, system-ui';
    ctx.fillText(
      point.segmentAvailable ? `点号 ${point.pointId}` : `点号 ${point.pointId}（缺测）`,
      x + 10,
      y + 4,
    );
  }
}
