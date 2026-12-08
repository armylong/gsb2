/**
 * Home overview sparkline. A cheap SVG from a dozen model samples; the final overview is
 * re-rendered once the worker returns the batch summary, without re-reading any data.
 */

export interface OverviewPoint {
  readonly t: number;
  readonly v: number;
}

const VIEW_H = 78;
const PAD_Y = 8;

export function makeSparkline(points: readonly OverviewPoint[], width = 260, height = VIEW_H): HTMLElement {
  const group = document.createElement('div');
  group.className = 'spark';

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');

  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    if (p.v < lo) lo = p.v;
    if (p.v > hi) hi = p.v;
  }
  if (!(hi > lo)) {
    hi = lo + 0.01;
  }
  const t0 = points[0]?.t ?? 0;
  const t1 = points[points.length - 1]?.t ?? 1;
  const xOf = (t: number) => ((t - t0) / Math.max(1, t1 - t0)) * width;
  const yOf = (v: number) => PAD_Y + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (height - PAD_Y * 2);

  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(p.t).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(' ');
  const area = `${line} L${width},${height} L0,${height} Z`;

  const fill = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  fill.setAttribute('d', area);
  fill.setAttribute('class', 'spark-fill');
  const stroke = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  stroke.setAttribute('d', line);
  stroke.setAttribute('class', 'spark-line');
  svg.append(fill, stroke);

  group.append(svg);
  return group;
}
