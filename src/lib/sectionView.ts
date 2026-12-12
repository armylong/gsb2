// 断面视图（Canvas）：当前测线 + 当前航次的沿线深度剖面。
// 渲染数据全部来自已加载切片并经“当前视图版本表”统一改正，
// 实时/固定视图绝不会在同一张图里混用两个版本。
import type { ChunkData } from '../types';
import type { DataStore } from './dataStore';
import type { ResolvedPoint } from './coordinator';

const WINDOW_POINTS = 600; // 断面窗口 ±300 点（1200m）

export class SectionView {
  private ctx: CanvasRenderingContext2D;
  private chunks: ChunkData[] = [];
  private lastPoint: ResolvedPoint | null = null;

  constructor(private canvas: HTMLCanvasElement, private store: DataStore) {
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.draw(this.lastPoint)).observe(canvas);
  }

  setChunks(chunks: ChunkData[]): void {
    this.chunks = chunks;
  }

  get windowPoints(): number {
    return WINDOW_POINTS;
  }

  draw(point: ResolvedPoint | null): void {
    this.lastPoint = point;
    const canvas = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!point) return;

    const voyage = point.selection.voyage;
    const line = point.selection.line;
    const centerIdx = point.selection.index;
    const lo = Math.max(0, centerIdx - WINDOW_POINTS / 2);
    const hi = Math.min(this.store.p.pointsPerLine - 1, centerIdx + WINDOW_POINTS / 2);

    // 收集窗口内点（按 idx 排序），逐点用当前视图版本表计算生效深度
    interface Pt {
      idx: number;
      s: number;
      depth: number;
      version: number;
      missing: boolean;
    }
    const pts: Pt[] = [];
    for (const chunk of this.chunks) {
      const start = chunk.chunk * this.store.p.chunkPoints;
      const a = Math.max(0, lo - start);
      const b = Math.min(chunk.depths.length - 1, hi - start);
      for (let i = a; i <= b; i++) {
        const globalIdx = start + i;
        const version = this.store.effectiveVersionAt(line, globalIdx, voyage);
        if (version === 0) {
          pts.push({ idx: globalIdx, s: chunk.ss[i], depth: NaN, version: 0, missing: true });
          continue;
        }
        const seg = Math.floor(globalIdx / this.store.p.segPoints);
        const off = this.store.corrections[line][this.store.offsetIndex(seg, version, voyage)];
        pts.push({
          idx: globalIdx,
          s: chunk.ss[i],
          depth: chunk.depths[i] + off,
          version,
          missing: false,
        });
      }
    }
    pts.sort((a, b) => a.idx - b.idx);
    const valid = pts.filter((p) => !p.missing);
    if (valid.length === 0) {
      ctx.fillStyle = '#ff7b72';
      ctx.font = '13px ui-sans-serif, system-ui';
      ctx.fillText('当前窗口整段缺测：等待补段改正单到达', 16, 28);
      this.drawAxes(w, h, lo, hi, NaN, NaN);
      this.drawMarker(point, w, h, lo, hi, NaN, NaN);
      return;
    }

    let minD = Infinity;
    let maxD = -Infinity;
    for (const p of valid) {
      minD = Math.min(minD, p.depth);
      maxD = Math.max(maxD, p.depth);
    }
    const pad = Math.max(0.2, (maxD - minD) * 0.12);
    minD -= pad;
    maxD += pad;

    this.drawAxes(w, h, lo, hi, minD, maxD);

    const xOf = (idx: number) => ((idx - lo) / Math.max(1, hi - lo)) * (w - 70) + 50;
    const yOf = (depth: number) => 20 + (1 - (depth - minD) / (maxD - minD)) * (h - 56);

    // 深度剖面：按生效版本分段着色，遇缺测抬笔（版本颜色即“没有混用版本”的可视证据）
    const versionColor = (v: number) => (v === 1 ? '#58a6ff' : v === 2 ? '#3fb950' : '#d29922');
    ctx.lineWidth = 1.8;
    let segStart = 0;
    for (let i = 1; i <= pts.length; i++) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const breakHere = i === pts.length || cur.missing || prev.missing || cur.version !== prev.version;
      if (breakHere) {
        if (!prev.missing) {
          ctx.strokeStyle = versionColor(prev.version);
          ctx.beginPath();
          for (let k = segStart; k < i; k++) {
            if (pts[k].missing) continue;
            const x = xOf(pts[k].idx);
            const y = yOf(pts[k].depth);
            if (k === segStart || pts[k - 1].missing) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        segStart = i;
      }
    }

    // 缺测区段标注
    ctx.strokeStyle = '#d1242f';
    ctx.setLineDash([5, 4]);
    ctx.fillStyle = '#ff7b72';
    ctx.font = '11px ui-sans-serif, system-ui';
    let gap: { a: number; b: number } | null = null;
    const flushGap = () => {
      if (!gap) return;
      const x1 = xOf(gap.a);
      const x2 = xOf(gap.b);
      const y = h - 18;
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
      ctx.fillText('缺测', (x1 + x2) / 2 - 12, y - 4);
      gap = null;
    };
    for (const p of pts) {
      if (p.missing) {
        if (!gap) gap = { a: p.idx, b: p.idx };
        else gap.b = p.idx;
      } else flushGap();
    }
    flushGap();
    ctx.setLineDash([]);

    this.drawMarker(point, w, h, lo, hi, minD, maxD);
  }

  private drawAxes(w: number, h: number, lo: number, hi: number, minD: number, maxD: number): void {
    const ctx = this.ctx;
    ctx.strokeStyle = '#30363d';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(50, 20);
    ctx.lineTo(50, h - 30);
    ctx.lineTo(w - 20, h - 30);
    ctx.stroke();
    ctx.fillStyle = '#8b949e';
    ctx.font = '11px ui-sans-serif, system-ui';
    ctx.fillText('深度 (m)', 8, 16);
    const spacing = this.store.p.spacingM;
    ctx.fillText(`沿线距离 ${(lo * spacing).toFixed(0)}m → ${(hi * spacing).toFixed(0)}m`, 56, h - 8);
    if (Number.isFinite(minD)) {
      for (let k = 0; k <= 4; k++) {
        const d = minD + ((maxD - minD) * k) / 4;
        const y = 20 + (1 - k / 4) * (h - 56);
        ctx.fillText(d.toFixed(2), 10, y + 4);
        ctx.strokeStyle = '#21262d';
        ctx.beginPath();
        ctx.moveTo(46, y);
        ctx.lineTo(w - 20, y);
        ctx.stroke();
      }
    }
  }

  private drawMarker(
    point: ResolvedPoint,
    w: number,
    h: number,
    lo: number,
    hi: number,
    minD: number,
    maxD: number,
  ): void {
    const ctx = this.ctx;
    const x = ((point.selection.index - lo) / Math.max(1, hi - lo)) * (w - 70) + 50;
    ctx.strokeStyle = point.segmentAvailable ? '#f2cc60' : '#ff7b72';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, 20);
    ctx.lineTo(x, h - 30);
    ctx.stroke();
    ctx.setLineDash([]);
    if (point.segmentAvailable && Number.isFinite(minD) && point.effectiveDepth !== null) {
      const y = 20 + (1 - (point.effectiveDepth - minD) / (maxD - minD)) * (h - 56);
      ctx.fillStyle = '#f2cc60';
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
