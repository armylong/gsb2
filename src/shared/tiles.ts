// 瓦片寻址、层级选择、覆盖查询 —— 总览与对照细看共用。
import type { Manifest, Segment, VersionId } from './types';
import { segCovers, segPaperBBox, paperToSeg, apply } from './coords';

export function tileUrl(segId: string, level: number, tx: number, ty: number): string {
  return `data/tiles/${segId}/L${level}/${tx}_${ty}.png`;
}

/** 屏幕上 1 纸面像素占 scale 像素时,应选用的金字塔层级(瓦片分辨率最接近屏幕) */
export function pickLevel(scale: number, maxLevel: number, minLevel: number): number {
  const natural = Math.round(Math.log2(1 / scale));
  return Math.max(minLevel, Math.min(maxLevel, natural));
}

export interface TileRef { seg: Segment; level: number; tx: number; ty: number }

/** 某版本覆盖指定纸面矩形所需的全部瓦片 */
export function tilesForPaperRect(
  m: Manifest, version: VersionId,
  rx0: number, ry0: number, rx1: number, ry1: number,
  level: number,
): TileRef[] {
  const out: TileRef[] = [];
  const ts = m.tileSize;
  for (const seg of m.segments) {
    if (seg.version !== version || level > seg.maxLevel) continue;
    const bb = segPaperBBox(seg);
    if (bb.x1 < rx0 || bb.x0 > rx1 || bb.y1 < ry0 || bb.y0 > ry1) continue;
    // 经该段仿射逆变换把纸面矩形映到图像坐标(反向段自然翻转),再算瓦片范围
    const inv = paperToSeg(seg);
    const p00 = apply(inv, rx0, ry0), p11 = apply(inv, rx1, ry1);
    const ix0 = Math.min(p00.x, p11.x), ix1 = Math.max(p00.x, p11.x);
    const iy0 = Math.min(p00.y, p11.y), iy1 = Math.max(p00.y, p11.y);
    const s = 2 ** level; // 1 瓦片像素 = s 原图像素
    const tx0 = Math.max(0, Math.floor(ix0 / s / ts));
    const ty0 = Math.max(0, Math.floor(iy0 / s / ts));
    const tx1 = Math.min(Math.ceil(seg.imgW / s / ts) - 1, Math.floor(ix1 / s / ts));
    const ty1 = Math.min(Math.ceil(seg.imgH / s / ts) - 1, Math.floor(iy1 / s / ts));
    for (let ty = ty0; ty <= ty1; ty++)
      for (let tx = tx0; tx <= tx1; tx++)
        out.push({ seg, level, tx, ty });
  }
  return out;
}

/** 纸面某点是否被某版本的任一段拍到 */
export function coveredAt(m: Manifest, version: VersionId, px: number, py: number): boolean {
  return m.segments.some(s => s.version === version && segCovers(s, px, py));
}

/** 纸面矩形在某版本的覆盖情况:full / none / partial */
export function coverageOfRect(
  m: Manifest, version: VersionId,
  rx0: number, ry0: number, rx1: number, ry1: number,
): 'full' | 'none' | 'partial' {
  let yes = 0, no = 0;
  const N = 6;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const px = rx0 + ((i + 0.5) / N) * (rx1 - rx0);
      const py = ry0 + ((j + 0.5) / N) * (ry1 - ry0);
      if (coveredAt(m, version, px, py)) yes++; else no++;
    }
  return no === 0 ? 'full' : yes === 0 ? 'none' : 'partial';
}
