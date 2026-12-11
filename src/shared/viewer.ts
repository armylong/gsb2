// 画布窗格:按纸面视图渲染某版本的分段瓦片,带缺失提示与晚到抑制。
// 总览(只取低清层)与对照细看(可到全分辨率)都用它。
import type { Manifest, VersionId } from './types';
import { mul, segToPaper, type Affine } from './coords';
import { tileUrl, tilesForPaperRect, pickLevel, coverageOfRect } from './tiles';

export interface View { cx: number; cy: number; scale: number } // 纸面中心点 + 屏幕px/纸面px

export function viewAffine(v: View, w: number, h: number): Affine {
  return [v.scale, 0, 0, v.scale, w / 2 - v.cx * v.scale, h / 2 - v.cy * v.scale];
}

interface Entry { img: HTMLImageElement | null; state: 'loading' | 'ok' | 'err'; gen: number }

export interface PaneStats {
  pending: number;
  failed: number;
  coverage: 'full' | 'none' | 'partial';
  level: number;
}

export class Pane {
  /** 视图代数:每次平移/缩放/切换版本 +1。晚到的瓦片若代数不符,直接丢弃不重绘。 */
  gen = 0;
  /** 晚到被丢弃的瓦片数(核对用:这些图绝不能闪到屏上) */
  staleArrivals = 0;
  private cache = new Map<string, Entry>();
  stats: PaneStats = { pending: 0, failed: 0, coverage: 'full', level: 0 };

  constructor(private minLevel: number) {}

  private fetch(seg: string, level: number, tx: number, ty: number, onSettle: () => void) {
    const key = `${seg}/L${level}/${tx}_${ty}`;
    const entry: Entry = { img: null, state: 'loading', gen: this.gen };
    this.cache.set(key, entry);
    const img = new Image();
    img.onload = () => {
      if (entry.gen !== this.gen) { this.staleArrivals++; return; } // 晚到:不触发重绘
      entry.img = img; entry.state = 'ok';
      onSettle();
    };
    img.onerror = () => {
      if (entry.gen !== this.gen) { this.staleArrivals++; return; }
      entry.state = 'err';
      onSettle();
    };
    img.src = tileUrl(seg, level, tx, ty);
  }

  retryFailed(onSettle: () => void) {
    for (const [key, e] of this.cache) {
      if (e.state !== 'err') continue;
      const [seg, lv, tt] = key.split('/');
      const [tx, ty] = tt.split('_').map(Number);
      this.cache.delete(key);
      this.fetch(seg, Number(lv.slice(1)), tx, ty, onSettle);
    }
  }

  render(
    ctx: CanvasRenderingContext2D, m: Manifest, version: VersionId,
    view: View, onSettle: () => void,
  ): PaneStats {
    const w = ctx.canvas.width, h = ctx.canvas.height;
    const rx0 = view.cx - w / 2 / view.scale, rx1 = view.cx + w / 2 / view.scale;
    const ry0 = view.cy - h / 2 / view.scale, ry1 = view.cy + h / 2 / view.scale;
    const maxLevel = Math.max(...m.segments.map(s => s.maxLevel));
    const level = pickLevel(view.scale, maxLevel, this.minLevel);
    const coverage = coverageOfRect(m, version, rx0, ry0, rx1, ry1);

    // 底:未拍摄区域(斜纹灰),拍到的部分由瓦片盖上;绝不用邻段内容补空缺
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#3a3a3f';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = -h; i < w; i += 14) { ctx.moveTo(i, 0); ctx.lineTo(i + h, h); }
    ctx.stroke();

    const V = viewAffine(view, w, h);
    let pending = 0, failed = 0;
    const refs = tilesForPaperRect(m, version, rx0, ry0, rx1, ry1, level);
    for (const ref of refs) {
      const key = `${ref.seg.id}/L${level}/${ref.tx}_${ref.ty}`;
      let e = this.cache.get(key);
      if (!e) {
        this.fetch(ref.seg.id, level, ref.tx, ref.ty, onSettle);
        e = this.cache.get(key)!;
      } else if (e.state === 'loading' && e.gen !== this.gen) {
        e.gen = this.gen; // 收养同 URL 的在途请求,避免换代后永远等待
      }
      if (e.state === 'loading') { pending++; continue; }
      if (e.state === 'err') { failed++; continue; }
      if (!e.img) continue;
      const s = 2 ** level, ts = m.tileSize;
      const T: Affine = [s, 0, 0, s, ref.tx * ts * s, ref.ty * ts * s]; // 瓦片px -> 图像px
      const M = mul(V, mul(segToPaper(ref.seg), T));
      ctx.setTransform(M[0], M[1], M[2], M[3], M[4], M[5]);
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(e.img, 0, 0);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.stats = { pending, failed, coverage, level };
    return this.stats;
  }
}

export interface MarkItem {
  id: string; kind: 'point' | 'circle';
  x: number; y: number; r: number;
  color: string; dashed: boolean; selected: boolean;
}

/** 在屏幕上画标记(缺损/点记/圈选)。纸面坐标 → 屏幕,跨接缝自然完整、重叠区只画一次。 */
export function drawMarks(
  ctx: CanvasRenderingContext2D, view: View, marks: MarkItem[],
) {
  const w = ctx.canvas.width, h = ctx.canvas.height;
  const V = viewAffine(view, w, h);
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  for (const mk of marks) {
    const sx = V[0] * mk.x + V[4], sy = V[3] * mk.y + V[5];
    if (sx < -60 || sx > w + 60 || sy < -60 || sy > h + 60) continue;
    ctx.strokeStyle = mk.color;
    ctx.fillStyle = mk.color;
    ctx.lineWidth = mk.selected ? 3 : 1.6;
    ctx.setLineDash(mk.dashed ? [5, 4] : []);
    if (mk.kind === 'circle') {
      const r = Math.max(8, mk.r * view.scale);
      ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(sx - 7, sy); ctx.lineTo(sx + 7, sy);
      ctx.moveTo(sx, sy - 7); ctx.lineTo(sx, sy + 7);
      ctx.stroke();
      ctx.beginPath(); ctx.arc(sx, sy, 3.5, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.fillText(mk.id, sx + 9, sy - 7);
  }
}
