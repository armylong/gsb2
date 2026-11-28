/**
 * Section diagram for one selected edge. SVG, two panels, clearly separated.
 *
 * LEFT — the true-scale section cut perpendicular to the selected edge.
 *   x = depth inward from the outer surface, z = height.
 *     outer wall at x = 0 between the two chamfers
 *     upper chamfer  from (0, h - wU) to (wU, h)
 *     lower chamfer  from (0, wL) to (wL, 0)
 *     lid faces at z = h (x >= wU) / z = 0 (x >= wL)
 *   A plastic box with a 3–9 mm chamfer on a 40 mm wall is genuinely a thin
 *   sliver at true scale; the right panel exists to magnify it. The depth axis
 *   under the section is annotated 0 / usable / requested, with the part of
 *   the request past `usable` painted red.
 *
 * RIGHT — a magnified window centred on the selected end's corner: lid face,
 *   45° band and the start of the wall, with the chamfer width dimensioned on
 *   it. The window size is printed so it is never confused with true scale.
 *
 * The selected edge's own length is a number in the caption: it runs *along*
 * the edge, which is not an axis of this cutting plane.
 */

import type { ChamferFit } from '../types';
import type { EdgeSectionInfo } from '../core/fit';
import { clear, h, s } from './dom';

export interface SectionViewOptions {
  edge: number;
  fit: ChamferFit;
  end: 'upper' | 'lower';
  /** Edge length along the profile, mm (annotated, not an axis here). */
  length: number;
  /** Interior angles at the two endpoints, radians (corner sharpness note). */
  endTurns: [number, number];
}

const W = 340;
const H = 232;
const LEFT_W = 120;

export class SectionView {
  private root: HTMLElement;
  private svg: SVGSVGElement;
  private caption: HTMLElement;
  private readout: HTMLElement;

  constructor() {
    this.svg = s('svg', { class: 'section-svg', viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet' });
    this.caption = h('div', { class: 'section-caption', 'data-test': 'section-caption' });
    this.readout = h('div', { class: 'section-readout', 'data-test': 'section-readout' });
    this.root = h('div', { class: 'section-view' }, [
      h('div', { class: 'section-title', text: '所选边的截面（真实比例）' }),
      this.svg,
      this.caption,
      this.readout,
    ]);
  }

  get element(): HTMLElement {
    return this.root;
  }

  render(info: EdgeSectionInfo, opts: SectionViewOptions): void {
    clear(this.svg);
    const { fit, end } = opts;
    const wU = fit.upper.effective;
    const wL = fit.lower.effective;
    const hgt = Math.max(fit.bandLimit, 1);
    const usable = Math.max(info.usable, 0);
    const applied = end === 'upper' ? wU : wL;
    const requested = end === 'upper' ? fit.upper.requested : fit.lower.requested;

    this.drawTrueSection({ wU, wL, hgt, usable, requested });
    this.svg.appendChild(s('line', { x1: LEFT_W + 8, y1: 4, x2: LEFT_W + 8, y2: H - 4, class: 'section-divider' }));
    this.drawCornerZoom({ end, applied });

    const corner = info.cornerConsumption.map((c) => c.toFixed(2)).join(' / ');
    const limitedNote = info.limited ? '（请求被收窄）' : '';
    const heightNote = info.heightLimited ? '（受拉伸高度限制）' : '';
    this.caption.textContent = `边 #${info.edge}：原长 ${info.length.toFixed(3)} mm · 该边可用倒角 ${usable.toFixed(3)} mm · 实际应用 ${applied.toFixed(3)} mm${limitedNote}${heightNote}`;
    const deg = (r: number) => ((r * 180) / Math.PI).toFixed(1);
    this.readout.textContent =
      `${end === 'upper' ? '上盖' : '下盖'}截面；两端内角 ${deg(opts.endTurns[0])}° / ${deg(opts.endTurns[1])}°，` +
      `沿边吃掉 ${corner} mm，平直段剩 ${info.straightRemainder.toFixed(2)} mm；` +
      `全轮廓每边上限 ${info.globalLimit.toFixed(3)} mm（最紧的是边 #${info.globalLimiterEdge}）。`;
  }

  // ----------------------------------------------------------- true section

  private drawTrueSection(args: { wU: number; wL: number; hgt: number; usable: number; requested: number }): void {
    const { wU, wL, hgt, usable, requested } = args;
    const axisW = 18;
    const padTop = 12;
    const padBottom = 56;
    const drawW = LEFT_W - axisW - 6;
    const drawH = H - padTop - padBottom;
    // Uniform scale keeps the 45° cuts reading as 45°. The depth range includes
    // `usable` so the annotation axis cannot run past the panel.
    const depth = Math.max(usable, wU, wL, 1) * 1.25;
    const scale = Math.min(drawW / depth, drawH / hgt);
    const x0 = axisW + 3;
    const y0 = H - padBottom;
    const px = (x: number) => x0 + x * scale;
    const pz = (z: number) => y0 - z * scale;

    this.svg.appendChild(s('text', { x: 0, y: 10, class: 'section-title-inline' }, ['真实比例']));

    const body = [
      [0, wL],
      [0, hgt - wU],
      [wU, hgt],
      [depth, hgt],
      [depth, 0],
      [wL, 0],
    ]
      .map(([x, z]) => `${px(x)},${pz(z)}`)
      .join(' ');
    this.svg.appendChild(s('polygon', { points: body, class: 'section-body' }));

    if (wU > 1e-6) {
      this.svg.appendChild(s('line', { x1: px(0), y1: pz(hgt - wU), x2: px(wU), y2: pz(hgt), class: 'section-chamfer-line' }));
    }
    if (wL > 1e-6) {
      this.svg.appendChild(s('line', { x1: px(0), y1: pz(wL), x2: px(wL), y2: pz(0), class: 'section-chamfer-line' }));
    }

    // Height axis: outer wall's two ends only, to keep the thin panel readable.
    this.svg.appendChild(s('line', { x1: x0 - 4, y1: pz(0), x2: x0 - 4, y2: pz(hgt), class: 'section-axis' }));
    this.svg.appendChild(s('text', { x: x0 - 7, y: pz(0) + 3, class: 'section-axis-label', 'text-anchor': 'end' }, ['0']));
    this.svg.appendChild(s('text', { x: x0 - 7, y: pz(hgt) + 3, class: 'section-axis-label', 'text-anchor': 'end' }, [hgt.toFixed(0)]));

    // Depth axis under the section. Tick marks only; the values go in a
    // two-line legend further down, which keeps short labels from colliding
    // with each other or with the zoom panel next door.
    const axisY = y0 + 10;
    const maxDepthX = px(depth);
    this.svg.appendChild(s('line', { x1: px(0), y1: axisY, x2: maxDepthX, y2: axisY, class: 'section-axis' }));
    for (const [x, cls] of [
      [px(0), 'section-axis'],
      [px(usable), 'section-bracket'],
    ] as const) {
      this.svg.appendChild(s('line', { x1: x, y1: axisY - 3, x2: x, y2: axisY + 3, class: cls }));
    }
    this.svg.appendChild(s('text', { x: px(0) + 2, y: axisY + 12, class: 'section-axis-label' }, ['0']));
    this.svg.appendChild(
      s('text', { x: maxDepthX, y: axisY + 12, class: 'section-axis-label', 'text-anchor': 'end' }, ['深度 →']),
    );

    // Legend: usable (teal) and requested (red, when clamped), stacked so both
    // fit in the narrow true-scale panel.
    const legendX = 2;
    const legendY = axisY + 26;
    this.svg.appendChild(s('line', { x1: legendX, y1: legendY - 4, x2: legendX + 8, y2: legendY - 4, class: 'section-bracket' }));
    this.svg.appendChild(
      s('text', { x: legendX + 11, y: legendY, class: 'section-bracket-label' }, [`可用 ${usable.toFixed(3)}`]),
    );
    if (requested > usable + 1e-9) {
      // Red band on the axis from the usable limit to the panel edge.
      const ox = px(usable);
      this.svg.appendChild(
        s('rect', { x: ox, y: axisY - 2, width: Math.max(maxDepthX - ox, 2), height: 4, class: 'section-over' }),
      );
      this.svg.appendChild(
        s('rect', { x: legendX, y: legendY + 6, width: 8, height: 3, class: 'section-over' }),
      );
      this.svg.appendChild(
        s('text', { x: legendX + 11, y: legendY + 11, class: 'section-over-label' }, [`请求 ${requested.toFixed(2)}`]),
      );
    }

    // Band names beside each 45° face.
    if (wU > 0.5) {
      this.svg.appendChild(
        s('text', { x: px(wU) + 3, y: pz(hgt - wU / 2) + 3, class: 'section-label' }, ['上']),
      );
    }
    if (wL > 0.5) {
      this.svg.appendChild(
        s('text', { x: px(wL) + 3, y: pz(wL / 2) + 3, class: 'section-label' }, ['下']),
      );
    }
  }

  // ------------------------------------------------------------- corner zoom

  /**
   * Magnified window around the selected end's corner. Both ends share one
   * coordinate system: d = distance down/up from the lid face, x = depth
   * inward. The solid is below the polyline (0, w) → (w, 0) → (window, 0),
   * which is exactly what makes the 45° cut and its junction readable.
   */
  private drawCornerZoom(args: { end: 'upper' | 'lower'; applied: number }): void {
    const { end, applied } = args;
    const w = Math.max(applied, 1e-6);
    const window = w * 2;
    const zx0 = LEFT_W + 14;
    const zRight = W - 6;
    const zTop = 22;
    const zBottom = H - 22;
    const availW = zRight - zx0;
    const availH = zBottom - zTop;
    const scale = Math.min(availW / window, availH / window);
    const drawn = window * scale;
    const xL = zx0;
    const yT = zTop;
    // d is measured from the selected lid plane. For the lower end the view is
    // flipped vertically so its lid still sits at the "lid line" edge of the
    // window and the 45° cut reads the same way round.
    const sx = (depth: number) => xL + depth * scale;
    const sy = (d: number) =>
      end === 'upper' ? yT + d * scale : yT + drawn - d * scale;

    this.svg.appendChild(s('rect', { x: xL, y: yT, width: drawn, height: drawn, class: 'section-zoom-window' }));

    // Lid line and wall line.
    this.svg.appendChild(s('line', { x1: sx(w), y1: sy(0), x2: sx(window), y2: sy(0), class: 'section-lid' }));
    this.svg.appendChild(s('line', { x1: sx(0), y1: sy(w), x2: sx(0), y2: sy(window), class: 'section-wall' }));
    // Solid block: under the chamfer + lid.
    this.svg.appendChild(
      s('polygon', {
        points: [
          [0, w],
          [w, 0],
          [window, 0],
          [window, window],
          [0, window],
        ]
          .map(([d, dd]) => `${sx(d)},${sy(dd)}`)
          .join(' '),
        class: 'section-body-zoom',
      }),
    );
    // The chamfer removes exactly the corner triangle above its 45° face:
    // (depth 0, lid) → (depth w, lid) → (depth 0, w down from the lid). Tinting
    // that triangle (rather than the whole square) marks the *cut-away*
    // material without painting part of the solid.
    const removed = end === 'upper'
      ? [
          [0, 0],
          [w, 0],
          [0, w],
        ]
      : [
          // Flipped view: d stays measured from the lid line, which is at the
          // bottom edge for the lower end, so the cut-away triangle is the one
          // above the diagonal there.
          [0, 0],
          [w, 0],
          [0, w],
        ];
    this.svg.appendChild(
      s('polygon', {
        points: removed.map(([d, dd]) => `${sx(d)},${sy(dd)}`).join(' '),
        class: 'section-chamfer-zoom',
      }),
    );
    this.svg.appendChild(s('line', { x1: sx(0), y1: sy(w), x2: sx(w), y2: sy(0), class: 'section-chamfer-line' }));
    this.svg.appendChild(
      s('text', {
        x: sx(w * 0.18) + 2,
        y: sy(w * 0.18) + 4,
        class: 'section-label',
      }, ['45°']),
    );
    this.svg.appendChild(
      s('text', { x: sx(w) + 5, y: sy(0) + 13, class: 'section-axis-label' }, ['削去部分']),
    );

    // Chamfer width dimension across the top of the window.
    const dimY = yT - 5;
    this.svg.appendChild(s('line', { x1: sx(0), y1: dimY, x2: sx(w), y2: dimY, class: 'section-bracket' }));
    this.svg.appendChild(s('line', { x1: sx(0), y1: dimY - 3, x2: sx(0), y2: dimY + 3, class: 'section-bracket' }));
    this.svg.appendChild(s('line', { x1: sx(w), y1: dimY - 3, x2: sx(w), y2: dimY + 3, class: 'section-bracket' }));
    this.svg.appendChild(
      s('text', { x: (sx(0) + sx(w)) / 2, y: dimY - 5, class: 'section-bracket-label', 'text-anchor': 'middle' }, [`w=${w.toFixed(2)}`]),
    );

    this.svg.appendChild(
      s('text', { x: xL, y: H - 6, class: 'section-axis-label' }, [
        `${end === 'upper' ? '上盖' : '下盖'}角点放大 · 窗口 ${window.toFixed(1)} mm`,
      ]),
    );
  }
}
