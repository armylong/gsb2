import {
  type Board,
  type CupDef,
  type GameState,
  type Move,
  type TrayDef,
  cupHoleIds,
} from './engine';

/** 插值用显示状态:offset 可为小数,orientT 为 0(沿向)..1(跨向) */
export interface DisplayState {
  offsets: Record<string, number>;
  orientT: Record<string, number>;
}

export interface DragVisual {
  trayId: string;
  /** 当前手指位置对应的整数目标偏移 */
  candidate: number;
  valid: boolean;
  reason?: string;
}

export interface DrawOpts {
  selectedTray?: string | null;
  drag?: DragVisual | null;
  flashCupIds?: Set<string>;
  flashHoleIds?: Set<string>;
  hintMove?: Move | null;
  tick: number;
}

const TRAY_COLORS: Record<string, string> = {
  T1: '#5eb2ef',
  T2: '#e8b34b',
  T3: '#5fbf7a',
  T4: '#a98ae0',
  Q1: '#5eb2ef',
  Q2: '#e8b34b',
  Q3: '#5fbf7a',
  Q4: '#a98ae0',
};

const CELL = 92;
const MARGIN = 72;

export class Renderer {
  readonly board: Board;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private minX: number;
  private minY: number;
  readonly width: number;
  readonly height: number;

  constructor(canvas: HTMLCanvasElement, board: Board) {
    this.canvas = canvas;
    this.board = board;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D 不可用');
    this.ctx = ctx;

    const xs = board.puzzle.holes.map((h) => h.x);
    const ys = board.puzzle.holes.map((h) => h.y);
    this.minX = Math.min(...xs);
    this.minY = Math.min(...ys);
    const spanX = Math.max(...xs) - this.minX + 1;
    const spanY = Math.max(...ys) - this.minY + 1;
    this.width = MARGIN * 2 + spanX * CELL;
    this.height = MARGIN * 2 + spanY * CELL;
  }

  mount(): void {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  holeCenter(holeId: string): { x: number; y: number } {
    const h = this.board.holeById.get(holeId)!;
    return {
      x: MARGIN + (h.x - this.minX) * CELL + CELL / 2,
      y: MARGIN + (h.y - this.minY) * CELL + CELL / 2,
    };
  }

  private trayUnit(tray: TrayDef): { ux: number; uy: number } {
    return tray.dir === 'h' ? { ux: 1, uy: 0 } : { ux: 0, uy: 1 };
  }

  /** 托盘在某(可小数)偏移下,槽位 index 的像素位置,允许外推(动画出板时用) */
  slotPos(tray: TrayDef, visualOffset: number, index: number): { x: number; y: number } {
    const first = this.holeCenter(tray.slots[0]);
    const { ux, uy } = this.trayUnit(tray);
    const j = index + visualOffset;
    return { x: first.x + ux * j * CELL, y: first.y + uy * j * CELL };
  }

  private crossSign(cup: CupDef): number {
    const tray = this.board.trayById.get(cup.homeTray)!;
    // 与引擎 cupHoleIds 的候选顺序保持一致
    const anchorId = tray.slots[cup.anchor]!;
    const anchor = this.board.holeById.get(anchorId)!;
    if (tray.dir === 'h') {
      const up = this.board.puzzle.holes.find((h) => h.x === anchor.x && h.y === anchor.y - 1);
      return up ? -1 : 1;
    }
    const left = this.board.puzzle.holes.find((h) => h.x === anchor.x - 1 && h.y === anchor.y);
    return left ? -1 : 1;
  }

  /** 杯子在显示状态下的几何:锚点与第二点(长杯按插值角度旋转) */
  cupGeometry(cup: CupDef, display: DisplayState): { p1: { x: number; y: number }; p2: { x: number; y: number } } {
    const tray = this.board.trayById.get(cup.homeTray)!;
    const off = display.offsets[cup.homeTray] ?? 0;
    const p1 = this.slotPos(tray, off, cup.anchor);
    if (cup.length === 1) return { p1, p2: p1 };
    const t = display.orientT[cup.id] ?? 0;
    const { ux, uy } = this.trayUnit(tray);
    const s = this.crossSign(cup);
    const ang = (s * (Math.PI / 2) * t);
    const dx = ux * Math.cos(ang) - uy * Math.sin(ang);
    const dy = ux * Math.sin(ang) + uy * Math.cos(ang);
    return { p1, p2: { x: p1.x + dx * CELL, y: p1.y + dy * CELL } };
  }

  hitTestTray(px: number, py: number, display: DisplayState): string | null {
    let best: { id: string; d: number } | null = null;
    for (const tray of this.board.puzzle.trays) {
      const off = display.offsets[tray.id] ?? 0;
      const a = this.slotPos(tray, off, 0);
      const b = this.slotPos(tray, off, tray.slots.length - 1);
      const minX = Math.min(a.x, b.x) - CELL * 0.42;
      const maxX = Math.max(a.x, b.x) + CELL * 0.42;
      const minY = Math.min(a.y, b.y) - CELL * 0.42;
      const maxY = Math.max(a.y, b.y) + CELL * 0.42;
      if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const d = Math.hypot(px - cx, py - cy);
        if (!best || d < best.d) best = { id: tray.id, d };
      }
    }
    return best?.id ?? null;
  }

  hitTestCup(px: number, py: number, display: DisplayState): string | null {
    for (const cup of [...this.board.puzzle.cups].reverse()) {
      const { p1, p2 } = this.cupGeometry(cup, display);
      if (cup.length === 1) {
        if (Math.hypot(px - p1.x, py - p1.y) <= CELL * 0.32) return cup.id;
      } else {
        // 胶囊形命中:到线段 p1-p2 的距离
        const vx = p2.x - p1.x;
        const vy = p2.y - p1.y;
        const len2 = vx * vx + vy * vy || 1;
        const t = Math.max(0, Math.min(1, ((px - p1.x) * vx + (py - p1.y) * vy) / len2));
        const qx = p1.x + t * vx;
        const qy = p1.y + t * vy;
        if (Math.hypot(px - qx, py - qy) <= CELL * 0.28) return cup.id;
      }
    }
    return null;
  }

  draw(state: GameState, display: DisplayState, opts: DrawOpts): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    this.drawBoardFrame();
    this.drawGoals(state);
    for (const tray of this.board.puzzle.trays) this.drawTrayBand(tray, display, opts);
    this.drawHoles(opts);
    for (const cup of this.board.puzzle.cups) this.drawCup(cup, display, opts);
    this.drawLabels();
    this.drawHint(opts);
  }

  private drawBoardFrame(): void {
    const ctx = this.ctx;
    ctx.fillStyle = '#f7f5f0';
    ctx.fillRect(0, 0, this.width, this.height);
    // 网格淡点
    ctx.fillStyle = '#e3ded4';
    for (const h of this.board.puzzle.holes) {
      const p = this.holeCenter(h.id);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawGoals(state: GameState): void {
    const ctx = this.ctx;
    for (const cup of this.board.puzzle.cups) {
      const have = new Set(cupHoleIds(this.board, cup, state).filter((h): h is string => h != null));
      const done = cup.goalHoles.every((g) => have.has(g)) && have.size === cup.goalHoles.length;
      for (const g of cup.goalHoles) {
        const p = this.holeCenter(g);
        ctx.save();
        ctx.strokeStyle = done ? '#2f9e44' : cup.color;
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, CELL * 0.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = done ? '#2f9e44' : cup.color;
        ctx.font = 'bold 11px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(cup.id, p.x + CELL * 0.28, p.y - CELL * 0.28);
        if (done) {
          ctx.font = 'bold 14px system-ui, sans-serif';
          ctx.fillText('✓', p.x - CELL * 0.38, p.y - CELL * 0.26);
        }
        ctx.restore();
      }
    }
  }

  private drawTrayBand(tray: TrayDef, display: DisplayState, opts: DragVisual | DrawOpts | null): void {
    const ctx = this.ctx;
    const visualOffset = display.offsets[tray.id] ?? 0;
    const a = this.slotPos(tray, visualOffset, 0);
    const b = this.slotPos(tray, visualOffset, tray.slots.length - 1);
    const horizontal = tray.dir === 'h';
    const x = Math.min(a.x, b.x) - CELL * 0.4;
    const y = Math.min(a.y, b.y) - CELL * 0.4;
    const w = horizontal ? Math.abs(b.x - a.x) + CELL * 0.8 : CELL * 0.8;
    const h = horizontal ? CELL * 0.8 : Math.abs(b.y - a.y) + CELL * 0.8;

    let fill = TRAY_COLORS[tray.id] ?? '#9aa4b2';
    let stroke = 'rgba(0,0,0,0.25)';
    const selected = (opts as DrawOpts)?.selectedTray === tray.id;
    const drag = (opts as DrawOpts)?.drag;
    if (drag && drag.trayId === tray.id) {
      fill = drag.valid ? '#46c78a' : '#e5484d';
      stroke = 'rgba(0,0,0,0.45)';
    } else if (selected) {
      stroke = '#1c2733';
    }
    const hint = (opts as DrawOpts)?.hintMove;
    if (hint && hint.kind === 'slide' && hint.trayId === tray.id) {
      const pulse = 0.5 + 0.5 * Math.sin((opts as DrawOpts).tick / 180);
      stroke = `rgba(214, 137, 16, ${0.55 + pulse * 0.45})`;
    }

    ctx.save();
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = fill;
    this.roundRect(x, y, w, h, 14);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = selected || drag ? 3 : 1.5;
    this.roundRect(x, y, w, h, 14);
    ctx.stroke();

    // 抽拉把手:在偏移增长方向的末端
    const { ux, uy } = this.trayUnit(tray);
    const end = this.slotPos(tray, visualOffset, tray.slots.length - 1);
    const hx = end.x + ux * CELL * 0.42;
    const hy = end.y + uy * CELL * 0.42;
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath();
    ctx.arc(hx, hy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** 标签固定在板面上、对齐托盘静态首槽,不随抽出移动;横托放下侧、竖托放顶部,避免同列遮挡 */
  private drawLabels(): void {
    const ctx = this.ctx;
    const topY = MARGIN - 26;
    for (const tray of this.board.puzzle.trays) {
      const anchor = this.slotPos(tray, 0, 0);
      const color = TRAY_COLORS[tray.id] ?? '#5a6572';
      const x = anchor.x;
      const y = tray.dir === 'v' ? topY : anchor.y + CELL * 0.62;
      ctx.save();
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = color;
      ctx.strokeStyle = 'rgba(247,245,240,0.92)';
      ctx.lineWidth = 3;
      ctx.strokeText(tray.label, x, y);
      ctx.fillText(tray.label, x, y);
      ctx.restore();
    }
  }

  private drawHoles(opts: DrawOpts): void {
    const ctx = this.ctx;
    for (const h of this.board.puzzle.holes) {
      const p = this.holeCenter(h.id);
      const flashing = opts.flashHoleIds?.has(h.id);
      ctx.beginPath();
      ctx.arc(p.x, p.y, CELL * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = flashing ? 'rgba(229,72,77,0.25)' : '#ffffff';
      ctx.fill();
      ctx.strokeStyle = flashing ? '#e5484d' : '#8a94a3';
      ctx.lineWidth = flashing ? 3 : 1.5;
      ctx.stroke();
    }
  }

  private drawCup(cup: CupDef, display: DisplayState, opts: DrawOpts): void {
    const ctx = this.ctx;
    const { p1, p2 } = this.cupGeometry(cup, display);
    const flashing = opts.flashCupIds?.has(cup.id);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = cup.color;
    if (cup.length === 1) {
      ctx.beginPath();
      ctx.arc(p1.x, p1.y, CELL * 0.3, 0, Math.PI * 2);
      ctx.fill();
    } else {
      this.capsule(p1, p2, CELL * 0.26);
      ctx.fill();
    }
    ctx.shadowColor = 'transparent';
    if (flashing) {
      const pulse = 0.5 + 0.5 * Math.sin(opts.tick / 120);
      ctx.strokeStyle = `rgba(180,20,30,${0.6 + pulse * 0.4})`;
      ctx.lineWidth = 4;
      if (cup.length === 1) {
        ctx.beginPath();
        ctx.arc(p1.x, p1.y, CELL * 0.32, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        this.capsule(p1, p2, CELL * 0.28);
        ctx.stroke();
      }
    }
    // 杯号
    ctx.fillStyle = '#fff';
    ctx.font = `bold ${cup.length === 2 ? 15 : 14}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;
    ctx.fillText(cup.id, mx, my);
    ctx.restore();
  }

  private drawHint(opts: DrawOpts): void {
    const hint = opts.hintMove;
    if (!hint) return;
    const ctx = this.ctx;
    const pulse = 0.5 + 0.5 * Math.sin(opts.tick / 180);
    ctx.save();
    ctx.strokeStyle = `rgba(214,137,16,${0.6 + pulse * 0.4})`;
    ctx.fillStyle = `rgba(214,137,16,${0.6 + pulse * 0.4})`;
    ctx.lineWidth = 3;
    if (hint.kind === 'rotate') {
      const cup = this.board.cupById.get(hint.cupId);
      if (!cup) return;
      const { p1 } = this.cupGeometry(cup, {
        offsets: Object.fromEntries(this.board.puzzle.trays.map((t) => [t.id, 0])),
        orientT: Object.fromEntries(this.board.puzzle.cups.map((c) => [c.id, 0])),
      });
      ctx.beginPath();
      ctx.arc(p1.x, p1.y, CELL * 0.46, -Math.PI * 0.8, Math.PI * 0.6);
      ctx.stroke();
    }
    ctx.restore();
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx;
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  private capsule(p1: { x: number; y: number }, p2: { x: number; y: number }, radius: number): void {
    const ctx = this.ctx;
    const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    ctx.beginPath();
    // 两端半圆(走外侧)闭合为胶囊
    ctx.arc(p1.x, p1.y, radius, angle + Math.PI / 2, angle - Math.PI / 2, true);
    ctx.arc(p2.x, p2.y, radius, angle - Math.PI / 2, angle + Math.PI / 2, true);
    ctx.closePath();
  }
}
