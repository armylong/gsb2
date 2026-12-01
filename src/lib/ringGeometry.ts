import { FULL_CIRCLE, norm, type Arc } from './geometry';

/**
 * 环的布局常量（viewBox 坐标）。
 * 0° 固定在正上方、顺时针递增；横竖屏只改变显示尺寸，角度坐标不变。
 */
export const VIEW_SIZE = 520;
export const CENTER = VIEW_SIZE / 2;

export const RING_OCCLUSION_IN = 150;
export const RING_OCCLUSION_OUT = 200;
export const RING_CANDIDATE_IN = 210;
export const RING_CANDIDATE_OUT = 250;

/** 角度（0°=正上方，顺时针）转笛卡尔坐标 */
export function polar(angleDeg: number, radius: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: CENTER + radius * Math.sin(rad),
    y: CENTER - radius * Math.cos(rad),
  };
}

/** 指针位置反推角度，结果规整到 [0,360) */
export function angleFromPoint(x: number, y: number): number {
  const dx = x - CENTER;
  const dy = CENTER - y;
  const rad = Math.atan2(dx, dy); // 正上方为 0，顺时针为正
  return norm((rad * 180) / Math.PI);
}

function arcPoint(radius: number, angle: number): string {
  const p = polar(angle, radius);
  return `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
}

/**
 * 环带扇形路径。span 接近整圈时用两段 180° 弧避免大弧标志失效。
 * 同环带上的相邻弧之间留 2px 表面缝（按半径换算成角度）。
 */
export function annularSectorPath(
  arc: Arc,
  rIn: number,
  rOut: number,
  gapDeg = 0,
): string {
  let span = arc.span;
  const gapEach = gapDeg / 2;
  let start = norm(arc.start + gapEach);
  if (span < gapDeg) {
    start = arc.start;
    span = Math.max(0.01, span);
  } else {
    span = span - gapDeg;
  }
  if (span >= FULL_CIRCLE - 0.05) {
    const mid = norm(start + 180);
    return [
      `M ${arcPoint(rOut, start)}`,
      `A ${rOut},${rOut} 0 0 1 ${arcPoint(rOut, mid)}`,
      `A ${rOut},${rOut} 0 0 1 ${arcPoint(rOut, start)}`,
      `L ${arcPoint(rIn, start)}`,
      `A ${rIn},${rIn} 0 0 0 ${arcPoint(rIn, mid)}`,
      `A ${rIn},${rIn} 0 0 0 ${arcPoint(rIn, start)}`,
      'Z',
    ].join(' ');
  }
  const end = norm(start + span);
  const largeArc = span > 180 ? 1 : 0;
  return [
    `M ${arcPoint(rOut, start)}`,
    `A ${rOut},${rOut} 0 ${largeArc} 1 ${arcPoint(rOut, end)}`,
    `L ${arcPoint(rIn, end)}`,
    `A ${rIn},${rIn} 0 ${largeArc} 0 ${arcPoint(rIn, start)}`,
    'Z',
  ].join(' ');
}

/** 环带中线半径（用于手柄与命中区） */
export function midRadius(rIn: number, rOut: number): number {
  return (rIn + rOut) / 2;
}

/** 高亮描边用的开放圆弧路径（中线） */
export function openArcPath(arc: Arc, radius: number): string {
  const span = Math.min(FULL_CIRCLE - 0.01, arc.span);
  const end = norm(arc.start + span);
  const largeArc = span > 180 ? 1 : 0;
  const p0 = polar(arc.start, radius);
  const p1 = polar(end, radius);
  return `M ${p0.x.toFixed(2)},${p0.y.toFixed(2)} A ${radius},${radius} 0 ${largeArc} 1 ${p1.x.toFixed(2)},${p1.y.toFixed(2)}`;
}
