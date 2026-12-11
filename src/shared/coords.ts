// 2D 仿射变换 [a,b,c,d,e,f]: x' = a*x + c*y + e ; y' = b*x + d*y + f
import type { Segment, Vec } from './types';

export type Affine = [number, number, number, number, number, number];

export function mul(m1: Affine, m2: Affine): Affine {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function invert(m: Affine): Affine {
  const det = m[0] * m[3] - m[1] * m[2];
  return [
    m[3] / det, -m[1] / det,
    -m[2] / det, m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
}

export function apply(m: Affine, x: number, y: number): Vec {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** 分段扫描的 图像像素 -> 纸面像素 变换,由四角位置推出 */
export function segToPaper(seg: Segment): Affine {
  const [c0, c1, , c3] = seg.corners;
  return [
    (c1.x - c0.x) / seg.imgW, (c1.y - c0.y) / seg.imgW,
    (c3.x - c0.x) / seg.imgH, (c3.y - c0.y) / seg.imgH,
    c0.x, c0.y,
  ];
}

/** 纸面 -> 图像像素(用于把纸面坐标的标记贴回某一版扫描) */
export function paperToSeg(seg: Segment): Affine {
  return invert(segToPaper(seg));
}

/** 纸面点是否落在该段拍摄范围内 */
export function segCovers(seg: Segment, px: number, py: number): boolean {
  const p = apply(paperToSeg(seg), px, py);
  return p.x >= 0 && p.x <= seg.imgW && p.y >= 0 && p.y <= seg.imgH;
}

/** 段在纸面上的包围盒 */
export function segPaperBBox(seg: Segment): { x0: number; y0: number; x1: number; y1: number } {
  const xs = seg.corners.map(c => c.x), ys = seg.corners.map(c => c.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
