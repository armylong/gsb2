/** Canvas renderer for the mechanical board. DOM-free so it can be screenshotted. */
import type { Level, SymbolMeta } from "./levels";
import { SYMBOL_META } from "./levels";
import type { FlapState, GameState } from "./engine";

export interface RenderModel {
  readonly level: Level;
  readonly state: GameState;
  readonly editor: Readonly<Record<string, import("./engine").Direction | null>>;
  readonly time: number;
}

const COLORS = {
  bg: "#101814",
  panel: "#1b2a22",
  panelEdge: "#2c4436",
  ink: "#e8dfc6",
  dim: "#8a9a8c",
  accent: "#d9a441",
  ok: "#9fd27a",
  bad: "#e06f5f",
  card: "#e6dcc0",
  cardShade: "#cfc3a2",
  face: "#1a211c",
};

/** Width/height the board lays itself out against. */
export const BOARD_WIDTH = 1120;
export const BOARD_HEIGHT = 356;

const HEADER_Y = 26;
const BOX_Y = 48;
const BOX_H = 178;
const CARD_INSET = 14;
const CARD_TOP = 30;
const CARD_H = 92;
const LEVER_Y = BOARD_HEIGHT - 58;

interface FlapBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

function flapBoxes(count: number): FlapBox[] {
  const margin = 44;
  const gap = 26;
  const usable = BOARD_WIDTH - margin * 2 - gap * (count - 1);
  const w = usable / count;
  return Array.from({ length: count }, (_, index) => ({
    x: margin + index * (w + gap),
    y: BOX_Y,
    w,
    h: BOX_H,
  }));
}

export class BoardRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly width: number;
  private readonly height: number;

  constructor(canvas: HTMLCanvasElement) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = BOARD_WIDTH * dpr;
    canvas.height = BOARD_HEIGHT * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D 不可用");
    ctx.scale(dpr, dpr);
    this.ctx = ctx;
    this.width = BOARD_WIDTH;
    this.height = BOARD_HEIGHT;
  }

  draw(model: RenderModel): void {
    const { ctx } = this;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, this.width, this.height);
    this.drawHeader(model);
    const boxes = flapBoxes(model.level.flaps.length);
    model.level.flaps.forEach((spec, index) => {
      const box = boxes[index];
      if (box) this.drawFlap(model, spec.id, box, index);
    });
    this.drawLevers(model);
  }

  private drawHeader(model: RenderModel): void {
    const { ctx } = this;
    ctx.textBaseline = "middle";
    ctx.fillStyle = COLORS.accent;
    ctx.font = "600 15px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillText(`第 ${String(model.state.tick).padStart(2, "0")} 拍`, 44, HEADER_Y);
    ctx.textAlign = "right";
    if (model.state.won) {
      ctx.fillStyle = COLORS.ok;
      ctx.fillText(`✓ 同拍停稳 · 等待位已清空`, BOARD_WIDTH - 44, HEADER_Y);
      return;
    }
    ctx.fillStyle = COLORS.dim;
    ctx.fillText(
      `目标  ${model.level.flaps
        .map((flap) => SYMBOL_META[model.level.target[flap.id] ?? ""]?.label ?? "?")
        .join("   ")}`,
      BOARD_WIDTH - 44,
      HEADER_Y,
    );
  }

  private drawFlap(model: RenderModel, flapId: string, box: FlapBox, index: number): void {
    const { ctx } = this;
    const spec = model.level.flaps[index];
    const flap = model.state.flaps[flapId];
    if (!spec || !flap) return;
    const target = model.level.target[flapId];
    const atTarget = spec.cycle[flap.position] === target;
    const settled = atTarget && flap.active === null && flap.queue.length === 0;

    // Housing
    roundRect(ctx, box.x, box.y, box.w, box.h, 10);
    ctx.fillStyle = COLORS.panel;
    ctx.fill();
    ctx.strokeStyle = settled ? COLORS.ok : COLORS.panelEdge;
    ctx.lineWidth = settled ? 2 : 1;
    ctx.stroke();

    // Label
    ctx.fillStyle = COLORS.ink;
    ctx.font = "600 16px 'Songti SC', 'Noto Serif SC', serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(spec.label, box.x + CARD_INSET + 2, box.y + 17);

    // Target hint on the right of the label
    const targetMeta = SYMBOL_META[target ?? ""];
    ctx.fillStyle = COLORS.dim;
    ctx.font = "11px ui-monospace, Menlo, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`目标 ${targetMeta?.glyph ?? "?"}`, box.x + box.w - CARD_INSET - 2, box.y + 18);

    const cardX = box.x + CARD_INSET;
    const cardY = box.y + CARD_TOP;
    const cardW = box.w - CARD_INSET * 2;
    this.drawCardStack(spec.cycle, flap, cardX, cardY, cardW, CARD_H, index, model.time);

    // Status + wait slots
    const statusY = box.y + BOX_H - 24;
    this.drawStatus(flap, box, statusY, atTarget);
    this.drawWaitSlots(spec.waitSlots, flap.queue.length, box, statusY);
  }

  private drawCardStack(
    cycle: readonly string[],
    flap: FlapState,
    x: number,
    y: number,
    w: number,
    h: number,
    index: number,
    time: number,
  ): void {
    const { ctx } = this;
    const halfH = h / 2;
    const hinge = y + halfH;
    const position = flap.position;
    const current = cycle[position] ?? "moon";
    const dir = flap.active?.dir ?? 1;
    const nextPos = flap.active ? (position + dir + cycle.length) % cycle.length : position;
    const next = cycle[nextPos] ?? current;

    const folding = flap.active !== null;
    const phase = folding ? (time / 1500 + index * 0.27) % 1 : 0;
    const glyphCenterY = y + halfH;

    // Bottom half: flips to the incoming face halfway through the fold.
    this.halfCard(x, hinge, w, halfH, phase >= 0.5 && folding ? next : current, glyphCenterY);

    // Top half: the outgoing half folds down, then the incoming half unfolds.
    if (!folding) {
      this.halfCard(x, y, w, halfH, current, glyphCenterY);
    } else if (phase < 0.5) {
      const squash = Math.max(1, halfH * (1 - phase * 2));
      this.halfCard(x, hinge - squash, w, squash, current, glyphCenterY);
    } else {
      const grow = Math.max(1, halfH * ((phase - 0.5) * 2));
      this.halfCard(x, hinge - grow, w, grow, next, glyphCenterY);
      // A thin shadow where the incoming half meets the hinge.
      ctx.fillStyle = "rgba(0,0,0,0.18)";
      ctx.fillRect(x + 2, hinge - 2, w - 4, 2);
    }

    // Hinge line
    ctx.strokeStyle = "rgba(0,0,0,0.55)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + 3, hinge);
    ctx.lineTo(x + w - 3, hinge);
    ctx.stroke();

    // Remaining-pages pips along the top edge.
    if (flap.active) {
      const count = flap.active.pages;
      const gap = 5;
      const pipW = 6;
      const total = count * pipW + (count - 1) * gap;
      let px = x + w - total - 8;
      for (let i = 0; i < count; i += 1) {
        ctx.fillStyle = i < flap.active.remaining ? COLORS.accent : COLORS.panelEdge;
        roundRect(ctx, px, y - 5, pipW, 3, 1.5);
        ctx.fill();
        px += pipW + gap;
      }
    }
  }

  /** Draws a half-card showing the given symbol, clipped to its own rect. */
  private halfCard(
    x: number,
    y: number,
    w: number,
    h: number,
    symbol: string,
    glyphCenterY: number,
  ): void {
    const { ctx } = this;
    const meta: SymbolMeta | undefined = SYMBOL_META[symbol];
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    roundRect(ctx, x + 2, y, w - 4, h, 5);
    ctx.fillStyle = COLORS.card;
    ctx.fill();
    ctx.strokeStyle = "rgba(60, 50, 30, 0.2)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = COLORS.face;
    ctx.font = `${Math.round(CARD_H * 0.62)}px 'Songti SC', 'Noto Serif SC', serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // The glyph is centred on the whole card, so each half crops it naturally.
    ctx.fillText(meta?.glyph ?? "?", x + w / 2, glyphCenterY);
    ctx.restore();
  }

  private drawStatus(flap: FlapState, box: FlapBox, y: number, atTarget: boolean): void {
    const { ctx } = this;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
    const x = box.x + CARD_INSET + 2;
    if (flap.active) {
      const arrow = flap.active.dir === 1 ? "→" : "←";
      ctx.fillStyle = COLORS.accent;
      ctx.fillText(`${arrow} 转 ${flap.active.remaining}/${flap.active.pages}`, x, y);
    } else if (flap.queue.length > 0) {
      ctx.fillStyle = COLORS.accent;
      ctx.fillText(`待接 ${flap.queue.length}`, x, y);
    } else if (atTarget) {
      ctx.fillStyle = COLORS.ok;
      ctx.fillText("● 已停稳", x, y);
    } else {
      ctx.fillStyle = COLORS.dim;
      ctx.fillText("○ 静止", x, y);
    }
  }

  private drawWaitSlots(waitSlots: number, filled: number, box: FlapBox, y: number): void {
    const { ctx } = this;
    const slotW = 13;
    const gap = 5;
    const totalW = waitSlots * slotW + Math.max(0, waitSlots - 1) * gap;
    const startX = box.x + box.w - CARD_INSET - 2 - totalW;
    ctx.font = "10px ui-monospace, Menlo, monospace";
    ctx.fillStyle = COLORS.dim;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    if (waitSlots > 0) ctx.fillText("等待位", startX - 40, y);
    for (let i = 0; i < waitSlots; i += 1) {
      const x = startX + i * (slotW + gap);
      roundRect(ctx, x, y - 6, slotW, 12, 2);
      ctx.fillStyle = i < filled ? COLORS.accent : COLORS.panelEdge;
      ctx.fill();
    }
  }

  private drawLevers(model: RenderModel): void {
    const { ctx } = this;
    const levers = model.level.levers;
    const spacing = BOARD_WIDTH / (levers.length + 1);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    levers.forEach((lever, index) => {
      const x = spacing * (index + 1);
      const staged = model.editor[lever.id];
      const linked = lever.flaps.length > 1;
      ctx.fillStyle = staged !== null ? COLORS.ink : COLORS.dim;
      ctx.font = "600 13px 'Songti SC', serif";
      ctx.fillText(lever.label, x, LEVER_Y - 22);
      ctx.font = "11px ui-monospace, Menlo, monospace";
      ctx.fillStyle = staged !== null ? COLORS.accent : COLORS.dim;
      ctx.fillText(
        staged === 1 ? "正拨 →" : staged === -1 ? "← 反拨" : linked ? "联杆 · 两块牌" : "未扳",
        x,
        LEVER_Y - 6,
      );
      roundRect(ctx, x - 56, LEVER_Y, 112, 24, 12);
      ctx.fillStyle = COLORS.panel;
      ctx.fill();
      roundRect(ctx, x - 56, LEVER_Y, 112, 24, 12);
      ctx.strokeStyle = staged !== null ? COLORS.accent : COLORS.panelEdge;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.font = "14px ui-monospace, Menlo, monospace";
      ctx.fillStyle = staged !== null ? COLORS.accent : COLORS.dim;
      ctx.fillText("←", x - 40, LEVER_Y + 12);
      ctx.fillText("→", x + 40, LEVER_Y + 12);
    });
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
