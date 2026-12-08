/**
 * Canvas 2D detail plot: two batches, brush selection, navigator, pins.
 *
 * `optimized` (shipped) decimates to per-column min/max points; `full` (benchmark only)
 * walks every reading in the window each frame. Both consume the identical observations.
 *
 * The full-mode code path lives in `fullMode.ts` and is only imported when the page is
 * opened with `?mode=full`, so it is not part of the normal detail bundle graph.
 */

import { clamp, formatClock, moisturePct, niceDomain, niceTicks, type WindowRange } from '../core/domain';
import type { BatchCode } from '../core/catalog';
import type { BatchDataset } from '../core/batches';
import { decimate, COLUMN_PX } from './decimate';
import type { DetailModel, DetailSnapshot, Selection } from './model';

export const SERIES_COLORS: Record<BatchCode, { light: string; dark: string }> = {
  A: { light: '#2a78d6', dark: '#3987e5' },
  B: { light: '#eb6834', dark: '#d95926' },
  C: { light: '#1baf7a', dark: '#199e70' },
};

export type RenderMode = 'optimized' | 'full';

export interface DrawInfo {
  readonly mode: RenderMode;
  readonly points: number;
  readonly drawMs: number;
  readonly window: WindowRange;
}

interface Metrics {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

interface Theme {
  surface: string;
  grid: string;
  axis: string;
  muted: string;
  ink: string;
  ink2: string;
  dark: boolean;
  brush: string;
  brushFill: string;
  gapWash: string;
}

const METRICS: Metrics = { left: 62, right: 18, top: 24, bottom: 34 };
const AXIS_FONT = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
const NAV_H = 54;

export interface PlotOptions {
  readonly model: DetailModel;
  readonly canvas: HTMLCanvasElement;
  readonly stage: HTMLElement;
  readonly nav: HTMLCanvasElement;
  readonly tooltip: HTMLElement;
  readonly mode?: RenderMode;
  readonly onDrawn?: (snapshot: DetailSnapshot, info: DrawInfo) => void;
  readonly onSelection?: (selection: Selection | null, inputAtMs: number) => void;
  readonly onWindowInput?: (window: WindowRange) => void;
}

export class Plot {
  readonly #model: DetailModel;
  readonly #canvas: HTMLCanvasElement;
  readonly #ctx: CanvasRenderingContext2D;
  readonly #stage: HTMLElement;
  readonly #nav: HTMLCanvasElement;
  readonly #navCtx: CanvasRenderingContext2D;
  readonly #tooltip: HTMLElement;
  readonly #mode: RenderMode;
  readonly #onDrawn?: (snapshot: DetailSnapshot, info: DrawInfo) => void;
  readonly #onSelection?: (selection: Selection | null, inputAtMs: number) => void;
  readonly #onWindowInput?: (window: WindowRange) => void;

  #width = 0;
  #height = 0;
  #dpr = 1;
  #navWidth = 0;
  #frame = 0;
  #drag: { kind: 'select' | 'pan'; startX: number; startWindow: WindowRange } | null = null;
  #brush: { a: number; b: number } | null = null;
  #hoverTime: number | null = null;
  #brushMode = false;
  #lastInfo: DrawInfo = { mode: 'optimized', points: 0, drawMs: 0, window: { t0: 0, t1: 0 } };
  #shape: { key: string; mins: Float32Array; maxes: Float32Array } | null = null;
  #unbind: Array<() => void> = [];

  constructor(options: PlotOptions) {
    this.#model = options.model;
    this.#canvas = options.canvas;
    this.#stage = options.stage;
    this.#nav = options.nav;
    this.#tooltip = options.tooltip;
    this.#mode = options.mode ?? 'optimized';
    this.#onDrawn = options.onDrawn;
    this.#onSelection = options.onSelection;
    this.#onWindowInput = options.onWindowInput;
    const ctx = this.#canvas.getContext('2d');
    const navCtx = this.#nav.getContext('2d');
    if (!ctx || !navCtx) throw new Error('Canvas 2D unavailable');
    this.#ctx = ctx;
    this.#navCtx = navCtx;
    this.setBrushMode(false);
    this.resize();
    this.#wire();
  }

  get lastInfo(): DrawInfo {
    return this.#lastInfo;
  }

  setBrushMode(on: boolean): void {
    this.#brushMode = on;
    this.#canvas.style.cursor = on ? 'crosshair' : 'grab';
  }

  resize(): void {
    const cssW = Math.max(320, Math.floor(this.#stage.clientWidth || 800));
    const cssH = Math.max(240, Math.floor(this.#stage.clientHeight || 480));
    this.#dpr = Math.min(2, window.devicePixelRatio || 1);
    this.#width = cssW;
    this.#height = cssH;
    this.#canvas.width = Math.round(cssW * this.#dpr);
    this.#canvas.height = Math.round(cssH * this.#dpr);
    this.#canvas.style.width = `${cssW}px`;
    this.#canvas.style.height = `${cssH}px`;
    this.#navWidth = cssW;
    this.#nav.width = Math.round(cssW * this.#dpr);
    this.#nav.height = Math.round(NAV_H * this.#dpr);
    this.#nav.style.width = `${cssW}px`;
    this.#nav.style.height = `${NAV_H}px`;
    this.invalidate();
  }

  dispose(): void {
    for (const off of this.#unbind) off();
    this.#unbind = [];
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  invalidate(): void {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#draw();
    });
  }

  #theme(): Theme {
    const root = getComputedStyle(document.documentElement);
    const dark = document.documentElement.dataset.theme === 'dark';
    const get = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback;
    return {
      surface: get('--surface-1', dark ? '#1a1a19' : '#fcfcfb'),
      grid: get('--gridline', dark ? '#2c2c2a' : '#e1e0d9'),
      axis: get('--baseline', dark ? '#383835' : '#c3c2b7'),
      muted: get('--ink-muted', '#898781'),
      ink: get('--ink-primary', dark ? '#f0efec' : '#0b0b0b'),
      ink2: get('--ink-secondary', dark ? '#c3c2b7' : '#52514e'),
      dark,
      brush: dark ? '#3987e5' : '#2a78d6',
      brushFill: dark ? 'rgba(57,135,229,0.18)' : 'rgba(42,120,214,0.13)',
      gapWash: dark ? 'rgba(255,255,255,0.055)' : 'rgba(11,11,11,0.055)',
    };
  }

  #color(code: BatchCode, dark: boolean): string {
    return SERIES_COLORS[code][dark ? 'dark' : 'light'];
  }

  #shownCodes(): BatchCode[] {
    const snap = this.#model.snapshot();
    return snap.compare ? [snap.primary, snap.compare] : [snap.primary];
  }

  #xOf(timeMs: number, win: WindowRange, plotW: number): number {
    const span = Math.max(1, win.t1 - win.t0);
    return METRICS.left + ((timeMs - win.t0) / span) * plotW;
  }

  #timeOf(x: number, win: WindowRange, plotW: number): number {
    return win.t0 + clamp((x - METRICS.left) / plotW, 0, 1) * (win.t1 - win.t0);
  }

  #plotW(): number {
    return Math.max(40, this.#width - METRICS.left - METRICS.right);
  }
  #plotH(): number {
    return Math.max(40, this.#height - METRICS.top - METRICS.bottom);
  }
  #x1(): number {
    return METRICS.left + this.#plotW();
  }
  #y1(): number {
    return this.#height - METRICS.bottom;
  }

  #indexRange(win: WindowRange): [number, number] {
    const i0 = Math.max(0, Math.floor(win.t0 / this.#model.intervalMs));
    const i1 = Math.min(this.#model.count - 1, Math.ceil(win.t1 / this.#model.intervalMs));
    return [i0, i1];
  }

  #domain(win: WindowRange, codes: BatchCode[]): [number, number] {
    let minV = Infinity;
    let maxV = -Infinity;
    const [i0, i1] = this.#indexRange(win);
    for (const code of codes) {
      const data = this.#model.dataOf(code);
      for (let i = i0; i <= i1; i += 1) {
        if (data.present[i] !== 1) continue;
        const v = data.values[i] as number;
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    return Number.isFinite(minV) ? niceDomain(minV, maxV, 0.06) : [0, 1];
  }

  async #draw(): Promise<void> {
    const snap = this.#model.snapshot();
    const theme = this.#theme();
    const codes = this.#shownCodes();
    const started = performance.now();
    const ctx = this.#ctx;
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.clearRect(0, 0, this.#width, this.#height);

    const domain = this.#domain(snap.window, codes);
    const plotH = this.#plotH();
    const yOf = (v: number) =>
      METRICS.top + (1 - (v - domain[0]) / Math.max(1e-9, domain[1] - domain[0])) * plotH;

    this.#drawGrid(theme, snap.window, domain);
    this.#drawGapBands(theme, snap);

    let points = 0;
    if (this.#mode === 'full') {
      const { drawFullSeries } = await import('./fullMode');
      for (const code of codes) {
        points += drawFullSeries({
          ctx,
          data: this.#model.dataOf(code),
          color: this.#color(code, theme.dark),
          window: snap.window,
          intervalMs: this.#model.intervalMs,
          xOf: (t) => this.#xOf(t, snap.window, this.#plotW()),
          yOf,
        });
      }
    } else {
      for (const code of codes) {
        points += this.#drawOptimized(code, snap.window, theme, yOf);
      }
    }

    this.#drawBrush(theme, snap);
    this.#drawPins(theme, snap, yOf);
    this.#drawAxis(theme, snap.window, domain);
    this.#drawHover(theme, snap.window);
    this.#drawNavigator(theme, snap);

    this.#lastInfo = {
      mode: this.#mode,
      points,
      drawMs: performance.now() - started,
      window: snap.window,
    };
    this.#onDrawn?.(snap, this.#lastInfo);
  }

  #drawOptimized(
    code: BatchCode,
    win: WindowRange,
    theme: Theme,
    yOf: (v: number) => number,
  ): number {
    const data = this.#model.dataOf(code);
    const plotW = this.#plotW();
    const [i0, i1] = this.#indexRange(win);
    const d = decimate({
      values: data.values,
      present: data.present,
      i0,
      i1,
      widthPx: plotW,
      columnPx: plotW > 700 ? COLUMN_PX : Math.max(0.75, plotW / 700),
    });
    if (d.indices.length === 0) return 0;

    const xs = new Float64Array(d.indices.length);
    const ys = new Float64Array(d.indices.length);
    const breaks = d.breaks;
    for (let k = 0; k < d.indices.length; k += 1) {
      xs[k] = this.#xOf((d.indices[k] as number) * this.#model.intervalMs, win, plotW);
      ys[k] = yOf(d.values[k] as number);
    }
    strokePolyline(this.#ctx, xs, ys, breaks, this.#color(code, theme.dark));
    return d.indices.length;
  }

  #drawGrid(theme: Theme, win: WindowRange, domain: [number, number]): void {
    const ctx = this.#ctx;
    const x0 = METRICS.left;
    const x1 = this.#x1();
    const y0 = METRICS.top;
    const y1 = this.#y1();
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.grid;
    ctx.beginPath();
    for (const v of niceTicks(domain[0], domain[1], Math.max(3, Math.floor(this.#plotH() / 46)))) {
      const y = Math.round(y0 + (1 - (v - domain[0]) / Math.max(1e-9, domain[1] - domain[0])) * (y1 - y0)) + 0.5;
      ctx.moveTo(x0, y);
      ctx.lineTo(x1, y);
    }
    const span = win.t1 - win.t0;
    const xTicks = Math.min(8, Math.max(2, Math.floor(this.#plotW() / 110)));
    for (let i = 0; i <= xTicks; i += 1) {
      const x = Math.round(this.#xOf(win.t0 + (span * i) / xTicks, win, this.#plotW())) + 0.5;
      ctx.moveTo(x, y0);
      ctx.lineTo(x, y1);
    }
    ctx.stroke();
    ctx.strokeStyle = theme.axis;
    halfLine(ctx, theme.axis, x0, Math.round(y1) + 0.5, x1, Math.round(y1) + 0.5);
  }

  #drawGapBands(theme: Theme, snap: DetailSnapshot): void {
    const data = this.#model.dataOf(snap.primary);
    const ctx = this.#ctx;
    const win = snap.window;
    const plotW = this.#plotW();
    const y0 = METRICS.top;
    const y1 = this.#y1();
    for (const gap of data.gaps) {
      const a = this.#xOf(gap.startIndex * this.#model.intervalMs, win, plotW);
      const b = this.#xOf((gap.startIndex + gap.length - 1) * this.#model.intervalMs, win, plotW);
      const x = Math.max(METRICS.left, a);
      const right = Math.min(this.#x1(), b);
      if (right - x < 1.5) continue;
      ctx.fillStyle = theme.gapWash;
      ctx.fillRect(x, y0, right - x, y1 - y0);
    }
  }

  #drawBrush(theme: Theme, snap: DetailSnapshot): void {
    let a: number | null = null;
    let b: number | null = null;
    if (this.#brush) {
      a = this.#brush.a;
      b = this.#brush.b;
    } else if (snap.selection) {
      a = snap.selection.fromTime;
      b = snap.selection.toTime;
    }
    if (a === null || b === null) return;
    const win = snap.window;
    const plotW = this.#plotW();
    const x0 = this.#xOf(Math.min(a, b), win, plotW);
    const x1 = this.#xOf(Math.max(a, b), win, plotW);
    if (x1 - x0 < 1) return;
    const ctx = this.#ctx;
    const y0 = METRICS.top;
    const y1 = this.#y1();
    ctx.fillStyle = theme.brushFill;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.strokeStyle = theme.brush;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x0) + 0.5, y0);
    ctx.lineTo(Math.round(x0) + 0.5, y1);
    ctx.moveTo(Math.round(x1) + 0.5, y0);
    ctx.lineTo(Math.round(x1) + 0.5, y1);
    ctx.stroke();
  }

  #drawPins(theme: Theme, snap: DetailSnapshot, yOf: (v: number) => number): void {
    const ctx = this.#ctx;
    const win = snap.window;
    const plotW = this.#plotW();
    for (const pin of snap.pins) {
      const x = this.#xOf(pin.time, win, plotW);
      if (x < METRICS.left - 10 || x > this.#x1() + 10) continue;
      const y = yOf(pin.value);
      const color = this.#color(pin.code, theme.dark);
      ctx.strokeStyle = color;
      ctx.globalAlpha = pin.code === snap.primary ? 0.55 : 0.36;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, METRICS.top);
      ctx.lineTo(Math.round(x) + 0.5, this.#y1());
      ctx.stroke();
      ctx.globalAlpha = 1;
      // 2px surface ring keeps the dot legible where it crosses the other series.
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fillStyle = theme.surface;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }

  #drawAxis(theme: Theme, win: WindowRange, domain: [number, number]): void {
    const ctx = this.#ctx;
    ctx.font = AXIS_FONT;
    ctx.fillStyle = theme.muted;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const y0 = METRICS.top;
    const y1 = this.#y1();
    const ticks = niceTicks(domain[0], domain[1], Math.max(3, Math.floor(this.#plotH() / 46)));
    const digits = ticks.some((v) => Math.abs(v * 100 - Math.round(v * 100)) > 0.01) ? 1 : 0;
    for (const v of ticks) {
      const y = y0 + (1 - (v - domain[0]) / Math.max(1e-9, domain[1] - domain[0])) * (y1 - y0);
      ctx.fillText(`${(v * 100).toFixed(digits)}%`, METRICS.left - 10, y);
    }
    ctx.textBaseline = 'top';
    ctx.textAlign = 'center';
    const span = win.t1 - win.t0;
    const xTicks = Math.min(8, Math.max(2, Math.floor(this.#plotW() / 110)));
    // Tick precision follows the tick *step*, so neighbouring labels never repeat.
    const step = span / xTicks;
    for (let i = 0; i <= xTicks; i += 1) {
      const t = win.t0 + step * i;
      ctx.fillText(
        formatClock(t, step),
        clamp(this.#xOf(t, win, this.#plotW()), METRICS.left + 16, this.#x1() - 16),
        y1 + 10,
      );
    }
  }

  #drawHover(theme: Theme, win: WindowRange): void {
    if (this.#hoverTime === null || this.#drag) return;
    const x = this.#xOf(this.#hoverTime, win, this.#plotW());
    if (x < METRICS.left || x > this.#x1()) return;
    halfLine(this.#ctx, theme.axis, Math.round(x) + 0.5, METRICS.top, Math.round(x) + 0.5, this.#y1());
  }

  /** Whole-batch min/max strip; cached per dataset + width. */
  #navShape(data: BatchDataset): { mins: Float32Array; maxes: Float32Array } {
    const key = `${data.summary.dataId}:${this.#navWidth}`;
    if (this.#shape && this.#shape.key === key) return this.#shape;
    const cols = Math.max(2, Math.floor(this.#navWidth / 2));
    const mins = new Float32Array(cols);
    const maxes = new Float32Array(cols);
    const n = data.values.length;
    for (let c = 0; c < cols; c += 1) {
      const c0 = Math.floor((c * n) / cols);
      const c1 = Math.max(c0, Math.floor(((c + 1) * n) / cols) - 1);
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = c0; i <= c1; i += 1) {
        if (data.present[i] !== 1) continue;
        const v = data.values[i] as number;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      mins[c] = lo;
      maxes[c] = hi;
    }
    this.#shape = { key, mins, maxes };
    return this.#shape;
  }

  #drawNavigator(theme: Theme, snap: DetailSnapshot): void {
    const ctx = this.#navCtx;
    const w = this.#navWidth;
    const h = NAV_H;
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const codes = this.#shownCodes();
    let lo = Infinity;
    let hi = -Infinity;
    for (const code of codes) {
      const data = this.#model.dataOf(code);
      lo = Math.min(lo, data.summary.minMoisture);
      hi = Math.max(hi, data.summary.maxMoisture);
    }
    if (!Number.isFinite(lo)) return;
    const pad = 10;
    const yOf = (v: number) => pad + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (h - pad * 2);

    for (const code of codes) {
      const data = this.#model.dataOf(code);
      const shape = this.#navShape(data);
      const cols = shape.mins.length;
      ctx.strokeStyle = this.#color(code, theme.dark);
      ctx.globalAlpha = 0.9;
      ctx.lineWidth = 1;
      ctx.beginPath();
      let open = false;
      for (let c = 0; c < cols; c += 1) {
        const minV = shape.mins[c] as number;
        const maxV = shape.maxes[c] as number;
        if (!Number.isFinite(minV)) continue;
        const x = (c / (cols - 1)) * w;
        if (!open) {
          ctx.moveTo(x, yOf(maxV));
          open = true;
        } else {
          ctx.lineTo(x, yOf(maxV));
          ctx.lineTo(x, yOf(minV));
        }
      }
      if (open) ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const duration = this.#model.durationMs;
    const wa = (snap.window.t0 / duration) * w;
    const wb = (snap.window.t1 / duration) * w;
    // A full-range window covers the strip: use a light hairline instead of a heavy wash.
    const covered = wb - wa >= w - 1;
    ctx.fillStyle = covered ? 'transparent' : theme.brushFill;
    if (!covered) ctx.fillRect(wa, 0, Math.max(2, wb - wa), h - 8);
    ctx.strokeStyle = covered ? theme.axis : theme.brush;
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.round(wa) + 0.5, 0.5, Math.max(2, Math.round(wb - wa)), h - 9);
  }

  #wire(): void {
    const canvas = this.#canvas;
    const nav = this.#nav;

    const onDown = (event: PointerEvent): void => {
      if (event.button !== 0 && event.button !== 1) return;
      const win = this.#model.window;
      // Drag pans by default; with the brush tool on (or with Shift held) it selects.
      // Panning stays available via the navigator, wheel and arrow keys.
      const pan = event.button === 1 || event.altKey || (!this.#brushMode && !event.shiftKey);
      this.#drag = { kind: pan ? 'pan' : 'select', startX: event.offsetX, startWindow: win };
      if (!pan) {
        const t = this.#timeOf(event.offsetX, win, this.#plotW());
        this.#brush = { a: t, b: t };
      }
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = pan ? 'grabbing' : 'crosshair';
      this.invalidate();
    };
    const onMove = (event: PointerEvent): void => {
      const d = this.#drag;
      if (d) {
        if (d.kind === 'pan') {
          const deltaX = event.offsetX - d.startX;
          const deltaMs = (-deltaX / this.#plotW()) * (d.startWindow.t1 - d.startWindow.t0);
          this.#onWindowInput?.({ t0: d.startWindow.t0 + deltaMs, t1: d.startWindow.t1 + deltaMs });
        } else {
          const t = this.#timeOf(event.offsetX, d.startWindow, this.#plotW());
          this.#brush = { a: this.#brush?.a ?? t, b: t };
          this.invalidate();
        }
        return;
      }
      this.#hoverTime = this.#timeOf(event.offsetX, this.#model.window, this.#plotW());
      this.#showTooltip(event);
      this.invalidate();
    };
    const onUp = (event: PointerEvent): void => {
      const d = this.#drag;
      this.#drag = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      canvas.style.cursor = this.#brushMode ? 'crosshair' : 'grab';
      if (d?.kind === 'select' && this.#brush) {
        const a = this.#brush.a;
        const b = this.#timeOf(event.offsetX, d.startWindow, this.#plotW());
        this.#brush = null;
        const minSpan = (d.startWindow.t1 - d.startWindow.t0) * 0.004;
        const selection = Math.abs(b - a) < minSpan ? null : this.#model.selectionFromTimes(a, b);
        this.#onSelection?.(selection, event.timeStamp);
      }
      this.invalidate();
    };
    const onLeave = (): void => {
      if (this.#drag) return;
      this.#hoverTime = null;
      this.#tooltip.hidden = true;
      this.invalidate();
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const anchor = this.#timeOf(event.offsetX, this.#model.window, this.#plotW());
      const scale = Math.exp(clamp(event.deltaY, -60, 60) / 220);
      this.#onWindowInput?.(zoomAround(this.#model.window, anchor, scale, this.#model.durationMs));
    };
    const onDouble = (): void => {
      this.#onWindowInput?.({ t0: 0, t1: this.#model.durationMs });
    };
    const onResize = (): void => this.resize();

    const onNavDown = (event: PointerEvent): void => {
      const win = this.#model.window;
      const t = (event.offsetX / Math.max(1, this.#navWidth)) * this.#model.durationMs;
      const span = win.t1 - win.t0;
      if (t >= win.t0 && t <= win.t1) {
        this.#drag = { kind: 'pan', startX: event.offsetX, startWindow: win };
        this.#navDrag = true;
      } else {
        this.#onWindowInput?.({ t0: t - span / 2, t1: t + span / 2 });
      }
      nav.setPointerCapture(event.pointerId);
    };
    const onNavMove = (event: PointerEvent): void => {
      if (!this.#drag || !this.#navDrag) return;
      const deltaMs = ((event.offsetX - this.#drag.startX) / Math.max(1, this.#navWidth)) * this.#model.durationMs;
      this.#onWindowInput?.({
        t0: this.#drag.startWindow.t0 + deltaMs,
        t1: this.#drag.startWindow.t1 + deltaMs,
      });
    };
    const onNavUp = (event: PointerEvent): void => {
      this.#navDrag = false;
      this.#drag = null;
      if (nav.hasPointerCapture(event.pointerId)) nav.releasePointerCapture(event.pointerId);
    };
    const onNavWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const anchor = (event.offsetX / Math.max(1, this.#navWidth)) * this.#model.durationMs;
      const scale = Math.exp(clamp(event.deltaY, -60, 60) / 220);
      this.#onWindowInput?.(zoomAround(this.#model.window, anchor, scale, this.#model.durationMs));
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDouble);
    nav.addEventListener('pointerdown', onNavDown);
    nav.addEventListener('pointermove', onNavMove);
    nav.addEventListener('pointerup', onNavUp);
    nav.addEventListener('pointercancel', onNavUp);
    nav.addEventListener('wheel', onNavWheel, { passive: false });
    window.addEventListener('resize', onResize);

    this.#unbind = [
      () => canvas.removeEventListener('pointerdown', onDown),
      () => canvas.removeEventListener('pointermove', onMove),
      () => canvas.removeEventListener('pointerup', onUp),
      () => canvas.removeEventListener('pointercancel', onUp),
      () => canvas.removeEventListener('pointerleave', onLeave),
      () => canvas.removeEventListener('wheel', onWheel),
      () => canvas.removeEventListener('dblclick', onDouble),
      () => nav.removeEventListener('pointerdown', onNavDown),
      () => nav.removeEventListener('pointermove', onNavMove),
      () => nav.removeEventListener('pointerup', onNavUp),
      () => nav.removeEventListener('pointercancel', onNavUp),
      () => nav.removeEventListener('wheel', onNavWheel),
      () => window.removeEventListener('resize', onResize),
    ];
  }

  #navDrag = false;

  #showTooltip(event: PointerEvent): void {
    const snap = this.#model.snapshot();
    const win = snap.window;
    const t = this.#timeOf(event.offsetX, win, this.#plotW());
    const idx = clamp(Math.round(t / this.#model.intervalMs), 0, this.#model.count - 1);
    const rows: string[] = [];
    for (const code of this.#shownCodes()) {
      const data = this.#model.dataOf(code);
      const present = data.present[idx] === 1;
      rows.push(`${code} ${present ? moisturePct(data.values[idx] as number) : '断档'}`);
    }
    this.#tooltip.textContent = `${formatTime(idx * this.#model.intervalMs)} · ${rows.join('   ')}`;
    const rect = this.#canvas.getBoundingClientRect();
    const x = Math.min(event.offsetX + 14, rect.width - 190);
    const y = Math.max(event.offsetY - 34, 4);
    this.#tooltip.style.transform = `translate(${Math.max(4, x)}px, ${y}px)`;
    this.#tooltip.hidden = false;
  }
}

function halfLine(
  ctx: CanvasRenderingContext2D,
  color: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

/** One path per series; breaks start a new subpath. */
function strokePolyline(
  ctx: CanvasRenderingContext2D,
  xs: Float64Array,
  ys: Float64Array,
  breaks: Uint8Array,
  color: string,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // With more points than pixels per column the geometry is sub-pixel; one path still
  // draws it correctly, we just avoid emitting breaks that are off-plot.
  ctx.beginPath();
  let open = false;
  let lastX = -Infinity;
  for (let k = 0; k < xs.length; k += 1) {
    const x = xs[k] as number;
    const y = ys[k] as number;
    if (x - lastX < 0.35 && k > 0 && breaks[k] !== 1) {
      ctx.lineTo(x, y);
      continue;
    }
    lastX = x;
    if (breaks[k] === 1) {
      if (open) ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x, y);
    } else if (!open) {
      ctx.moveTo(x, y);
      open = true;
    } else {
      ctx.lineTo(x, y);
    }
    open = true;
  }
  ctx.stroke();
}

function formatTime(ms: number): string {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function zoomAround(win: WindowRange, anchor: number, factor: number, durationMs: number): WindowRange {
  const span = win.t1 - win.t0;
  const next = clamp(span * factor, 20_000, durationMs);
  const ratio = clamp((anchor - win.t0) / Math.max(1, span), 0, 1);
  const t0 = anchor - next * ratio;
  return { t0, t1: t0 + next };
}

