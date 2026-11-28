/**
 * Plan-view profile editor (SVG, 1 unit = 1 mm). The plan view is the primary
 * editing surface: drag corner handles, and the extrusion height/section live
 * in the panels beside it.
 *
 * - Committed (valid) points draw as a solid outline; the candidate drag is a
 *   dashed outline so an invalid drag is visibly distinct without destroying
 *   the model.
 * - Every invalid corner is ringed and labelled; the summary line names the
 *   specific corner and what is wrong there.
 * - Reset restores the preset the user last loaded.
 */

import type { BuiltModel, ProfileIssue, Vec2 } from '../types';
import { clear, h, s } from './dom';

export interface PlanViewCallbacks {
  onDragStart: (index: number) => void;
  onDragMove: (index: number, point: Vec2) => void;
  onDragEnd: (index: number) => void;
  onReset: () => void;
  onEditHeight: (height: number) => void;
  onEdgePick: (edge: number) => void;
}

export class PlanView {
  private root: HTMLElement;
  private svg: SVGSVGElement;
  private callbacks: PlanViewCallbacks;
  private committed: Vec2[] = [];
  private candidate: Vec2[] = [];
  private issues: ProfileIssue[] = [];
  private dragging: number | null = null;
  private rejected = false;
  private selectedEdge: number | null = null;
  private highlighted: number[] = [];
  private view: { cx: number; cy: number; scale: number } = { cx: 0, cy: 0, scale: 1 };
  private px: { w: number; h: number } = { w: 800, h: 240 };
  private resizeObserver: ResizeObserver | null = null;
  private model: BuiltModel | null = null;

  constructor(callbacks: PlanViewCallbacks) {
    this.callbacks = callbacks;
    // SVG user units are CSS pixels: the viewBox tracks the stage size so the
    // world-to-screen scale stays uniform (no letterboxing that shrinks a
    // wide polygon inside a short, wide panel).
    this.svg = s('svg', { class: 'plan-svg', viewBox: '0 0 800 240', preserveAspectRatio: 'xMidYMid meet' });
    const status = h('div', { class: 'plan-status', 'aria-live': 'polite' });
    const hud = h('div', { class: 'plan-hud' });
    const reset = h('button', { class: 'btn btn-small', type: 'button', text: '重置轮廓' });
    reset.addEventListener('click', () => this.callbacks.onReset());
    const heightInput = h('input', { type: 'number', class: 'num-input num-small', min: '0.1', step: '0.5', value: '40' });
    heightInput.addEventListener('change', () => {
      const v = Number(heightInput.value);
      if (Number.isFinite(v) && v > 0) this.callbacks.onEditHeight(v);
    });
    const heightLabel = h('label', { class: 'inline-field' }, [h('span', { text: '拉伸高度 (mm)' }), heightInput]);
    // Always-on-top plan view layout: square canvas plus a bottom strip.
    const stage = h('div', { class: 'plan-stage' }, [this.svg, hud]);
    this.root = h('div', { class: 'plan-view' }, [
      stage,
      h('div', { class: 'plan-bottom' }, [heightLabel, reset]),
      status,
    ]);
    this.statusEl = status;
    this.heightInput = heightInput;
    // Track the stage's real pixel size so the viewBox always matches it.
    const stageEl = stage;
    const syncSize = () => {
      const w = Math.max(stageEl.clientWidth, 1);
      const hgt = Math.max(stageEl.clientHeight, 1);
      const changed = w !== this.px.w || hgt !== this.px.h;
      this.px = { w, h: hgt };
      this.svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
      // Re-fit whenever the stage changes size, otherwise the initial fit
      // (taken before layout) would leave the polygon tiny in a corner.
      if (changed) {
        if (this.committed.length) this.fitTo(this.committed);
        else this.render();
      }
    };
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(syncSize);
      this.resizeObserver.observe(stageEl);
    }
    syncSize();

    // Screen -> SVG user units. Done with explicit 2×2 matrix inversion
    // instead of DOMMatrix#transformPoint, which not every engine ships.
    const pointerToSvg = (ev: PointerEvent): Vec2 => {
      const ctm = this.svg.getScreenCTM();
      if (!ctm) return [0, 0];
      const det = ctm.a * ctm.d - ctm.b * ctm.c;
      if (Math.abs(det) < 1e-12) return [0, 0];
      const x = ev.clientX - ctm.e;
      const y = ev.clientY - ctm.f;
      return [(ctm.d * x - ctm.c * y) / det, (-ctm.b * x + ctm.a * y) / det];
    };

    const local = (ev: PointerEvent): Vec2 => {
      const pt = pointerToSvg(ev);
      return [(pt[0] - this.view.cx) / this.view.scale, (pt[1] - this.view.cy) / this.view.scale];
    };

    this.svg.addEventListener('pointerdown', (ev) => {
      const target = ev.target as SVGElement;
      const idxAttr = target.getAttribute('data-corner');
      if (idxAttr !== null) {
        ev.preventDefault();
        const idx = Number(idxAttr);
        this.dragging = idx;
        try {
          (this.svg as unknown as Element).setPointerCapture?.(ev.pointerId);
        } catch {
          /* capture is best-effort */
        }
        this.callbacks.onDragStart(idx);
        return;
      }
      const edgeAttr = target.getAttribute('data-edge');
      if (edgeAttr !== null) {
        const e = Number(edgeAttr);
        if (Number.isFinite(e)) this.callbacks.onEdgePick(e);
      }
    });
    this.svg.addEventListener('pointermove', (ev) => {
      if (this.dragging === null) return;
      const p = local(ev);
      this.callbacks.onDragMove(this.dragging, [round(p[0], 0.1), round(p[1], 0.1)]);
    });
    const end = (ev: PointerEvent) => {
      if (this.dragging === null) return;
      const idx = this.dragging;
      this.dragging = null;
      (this.svg as unknown as HTMLElement).releasePointerCapture?.(ev.pointerId);
      this.callbacks.onDragEnd(idx);
    };
    this.svg.addEventListener('pointerup', end);
    this.svg.addEventListener('pointercancel', end);
    this.svg.addEventListener('pointerleave', (ev) => {
      if (this.dragging !== null) end(ev);
    });
  }

  private statusEl: HTMLElement;
  private heightInput: HTMLInputElement;

  get element(): HTMLElement {
    return this.root;
  }

  setHeight(height: number): void {
    if (document.activeElement !== this.heightInput) this.heightInput.value = String(round(height, 0.01));
  }

  setState(state: {
    committed: Vec2[];
    candidate: Vec2[];
    issues: ProfileIssue[];
    dragging: number | null;
    rejected: boolean;
    model: BuiltModel | null;
    selectedEdge: number | null;
    highlighted: number[];
  }): void {
    this.committed = state.committed;
    this.candidate = state.candidate;
    this.issues = state.issues;
    this.dragging = state.dragging;
    this.rejected = state.rejected;
    this.selectedEdge = state.selectedEdge;
    this.highlighted = state.highlighted;
    this.model = state.model;
    this.render();
  }

  /** Fit the view to the committed polygon; call once per preset or resize. */
  fitTo(points: readonly Vec2[]): void {
    if (!points.length) return;
    const minX = Math.min(...points.map((p) => p[0]));
    const maxX = Math.max(...points.map((p) => p[0]));
    const minY = Math.min(...points.map((p) => p[1]));
    const maxY = Math.max(...points.map((p) => p[1]));
    const spanX = Math.max(maxX - minX, 1);
    const spanY = Math.max(maxY - minY, 1);
    const pad = 0.12;
    // Space reserved on the right/bottom for edge-length labels.
    const margin = 34;
    const usableW = Math.max(this.px.w - margin * 2, 40);
    const usableH = Math.max(this.px.h - margin * 2, 40);
    const scale = Math.min(usableW / (spanX * (1 + pad * 2)), usableH / (spanY * (1 + pad * 2)));
    this.view = {
      cx: this.px.w / 2 - ((minX + maxX) / 2) * scale,
      cy: this.px.h / 2 - ((minY + maxY) / 2) * scale,
      scale,
    };
    this.render();
  }

  dispose(): void {
    this.resizeObserver?.disconnect();
  }

  private render(): void {
    clear(this.svg);
    const pts = this.committed.length ? this.committed : this.candidate;
    const toSvg = (p: Vec2): Vec2 => [this.view.cx + p[0] * this.view.scale, this.view.cy + p[1] * this.view.scale];

    // chamfer outline (inset ring) for the upper lid, dashed, to show the
    // face the bright line actually sits on.
    if (this.model && this.model.fit.upper.effective > 0 && this.model.insets.upper.length >= 3) {
      const ring = this.model.insets.upper;
      const d = ring.map((p, i) => `${i === 0 ? 'M' : 'L'}${toSvg(p)[0]} ${toSvg(p)[1]}`).join(' ') + ' Z';
      this.svg.appendChild(s('path', { d, class: 'plan-inset', 'data-test': 'plan-inset' }));
    }

    if (!pts.length) return;
    const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${toSvg(p)[0]} ${toSvg(p)[1]}`).join(' ') + ' Z';
    this.svg.appendChild(s('path', { d: pathD, class: 'plan-fill' }));
    this.svg.appendChild(s('path', { d: pathD, class: 'plan-outline' }));

    // Candidate outline: a live valid drag is drawn dashed, and a rejected
    // release keeps its red dashed outline so the user sees where it landed.
    if ((this.dragging !== null || this.rejected) && this.candidate.length >= 3) {
      const candDiffers = this.candidate.some((q, i) => pts[i] && (q[0] !== pts[i][0] || q[1] !== pts[i][1]));
      if (!candDiffers) {
        // Nothing to show when the candidate matches the model.
      } else {
        const cd = this.candidate.map((p, i) => `${i === 0 ? 'M' : 'L'}${toSvg(p)[0]} ${toSvg(p)[1]}`).join(' ') + ' Z';
        this.svg.appendChild(s('path', { d: cd, class: 'plan-candidate' }));
      }
    }

    // Edges (clickable) and highlights.
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      const a = toSvg(p);
      const b = toSvg(q);
      const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const isSel = this.selectedEdge === i;
      const isHi = this.highlighted.includes(i);
      const line = s('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: isSel ? 'plan-edge plan-edge-selected' : isHi ? 'plan-edge plan-edge-clamped' : 'plan-edge', 'data-edge': i });
      this.svg.appendChild(line);
      // Edge-length label only for edges long enough on screen to carry it
      // clear of the line. Short edges are listed in the edge picker anyway,
      // and labelling them here would collide with the corner numbers.
      const screenLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const isLong = screenLen > 46;
      if (isLong) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l = Math.hypot(dx, dy) || 1;
        // Outward normal (right normal of a CCW edge) in SVG space.
        const nx = dy / l;
        const ny = -dx / l;
        const off = 12;
        this.svg.appendChild(
          s('text', {
            x: mid[0] + nx * off,
            y: mid[1] + ny * off,
            class: isSel ? 'plan-edge-label plan-edge-label-sel' : 'plan-edge-label',
            'text-anchor': 'middle',
            'dominant-baseline': 'middle',
            'data-test': `edge-len-${i}`,
          }, [`${Math.hypot(q[0] - p[0], q[1] - p[1]).toFixed(2)}`]),
        );
      }
    });

    // Corner handles, numbered; invalid corners ringed on the rejected
    // candidate so the ring sits where the user actually dropped the corner.
    const badIdx = new Set<number>();
    for (const issue of this.issues) for (const p of issue.points ?? []) badIdx.add(p);
    const ringSource = this.rejected || this.dragging !== null ? this.candidate : pts;
    pts.forEach((p, i) => {
      const pos = toSvg(p);
      if (badIdx.has(i)) {
        const rp = ringSource[i];
        const rpos = rp ? toSvg(rp) : pos;
        this.svg.appendChild(s('circle', { cx: rpos[0], cy: rpos[1], r: 11, class: 'plan-corner-bad-ring' }));
      }
      const handle = s('circle', { cx: pos[0], cy: pos[1], r: 6, class: 'plan-corner', 'data-corner': i, 'data-test': `corner-${i}` });
      if (this.dragging === i) handle.setAttribute('class', 'plan-corner plan-corner-active');
      this.svg.appendChild(handle);
      // Place the index on the outward bisector so it never sits on either
      // adjacent edge (and never collides with an edge-length label).
      const prevP = pts[(i + pts.length - 1) % pts.length];
      const nextP = pts[(i + 1) % pts.length];
      const pa = toSvg(prevP);
      const na = toSvg(nextP);
      let ox = pos[0] - (pa[0] + na[0]) / 2;
      let oy = pos[1] - (pa[1] + na[1]) / 2;
      const ol = Math.hypot(ox, oy) || 1;
      ox = (ox / ol) * 16;
      oy = (oy / ol) * 16;
      this.svg.appendChild(
        s('text', {
          x: pos[0] + ox,
          y: pos[1] + oy,
          class: 'plan-corner-label',
          'text-anchor': 'middle',
          'dominant-baseline': 'middle',
        }, [`#${i}`]),
      );
    });

    // Issue labels near each problematic corner in the candidate.
    for (const issue of this.issues) {
      const idx = (issue.points ?? [])[0];
      if (idx === undefined) continue;
      // `base` is the model outline; the rejected candidate is the shape to
      // point at, since that is where the problem is.
      const src = this.rejected || this.dragging !== null ? this.candidate[idx] : pts[idx];
      if (!src) continue;
      const pos = toSvg(src);
      const short = issue.code === 'ccw' ? '环绕反了' : issue.code === 'concave' ? '凹角' : issue.code === 'duplicate-point' ? '重合' : issue.code === 'degenerate-edge' ? '边太短' : '无效';
      this.svg.appendChild(s('text', { x: pos[0], y: pos[1] + 22, class: 'plan-issue-label', 'text-anchor': 'middle', 'data-test': `issue-${idx}` }, [`❗ ${short}`]));
    }

    // Summary under the canvas.
    const errorCount = this.issues.length;
    if (errorCount && (this.dragging !== null || this.rejected)) {
      const first = [...this.issues].sort((a, b) => (b.severityValue ?? 0) - (a.severityValue ?? 0))[0];
      this.statusEl.textContent = `${first.message} 已保留上一版可用模型。`;
      this.statusEl.className = 'plan-status plan-status-bad';
    } else {
      const area = this.model ? this.model.profile.area : 0;
      this.statusEl.textContent = `凸轮廓 · ${pts.length} 角 · 面积 ${area.toFixed(0)} mm² · 每边可容纳倒角 ${this.model ? this.model.fit.clearanceLimit.toFixed(3) : '—'} mm`;
      this.statusEl.className = 'plan-status';
    }
  }
}

function round(v: number, step: number): number {
  return Math.round(v / step) * step;
}
