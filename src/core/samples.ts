// 两份内置样片(点位由网页自己画, 坐标与编号固定, 便于复核与重算)。
//
// 样片一 corner: 点恰好落在网格公共角/公共边, 并有一枚点同时压在「样片外框底边」
//   与「网格底外框 + 内部竖格线交点」上(P007), 专门检验需求 2 的边界去处。
// 样片二 crossframe: 多枚点跨到样片外框之外/压框线, 默认网格有一整行格子的格心
//   落在样片外框外(超出范围), 用于检验需求 3 的三种状态分清。

import type { DotPoint, Sample } from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ScatterSpec {
  count: number;
  seed: number;
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  rMin: number;
  rMax: number;
  /** 与已有设计点的最小间距。 */
  minDist: number;
  idStart: number;
}

/** 用固定种子生成确定性的室内散点(每次加载坐标完全一致)。 */
function scatter(base: DotPoint[], spec: ScatterSpec): DotPoint[] {
  const rand = mulberry32(spec.seed);
  const out: DotPoint[] = [];
  const all = [...base];
  let nextId = spec.idStart;
  let guard = 0;
  while (out.length < spec.count && guard < 4000) {
    guard += 1;
    const x = Math.round(spec.xMin + rand() * (spec.xMax - spec.xMin));
    const y = Math.round(spec.yMin + rand() * (spec.yMax - spec.yMin));
    const r = Math.round(spec.rMin + rand() * (spec.rMax - spec.rMin));
    const tooClose = all.some((p) => Math.hypot(p.x - x, p.y - y) < spec.minDist);
    if (tooClose) continue;
    const dot: DotPoint = { id: `P${String(nextId).padStart(3, '0')}`, x, y, r };
    nextId += 1;
    out.push(dot);
    all.push(dot);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 样片一: 格角对齐
//  默认网格: cell=80, 10 列 × 7 行, 原点 (110,100), 旋转 0。
//  竖格线 x = 110 + 80k (k=0..10): 110,190,270,350,430,510,590,670,750,830,910
//  横格线 y = 100 + 80l (l=0..7): 100,180,260,340,420,500,580,660
//  样片外框: x 70..930, y 60..660  (底边 y=660 与网格底外框重合)
// ---------------------------------------------------------------------------

const cornerSpecial: DotPoint[] = [
  { id: 'P001', x: 270, y: 260, r: 7, note: '恰好落在内部公共角(竖线 k=2 × 横线 l=2)' },
  { id: 'P002', x: 430, y: 340, r: 7, note: '恰好落在内部公共角(k=4 × l=3)' },
  { id: 'P003', x: 590, y: 500, r: 7, note: '恰好落在内部公共角(k=6 × l=5)' },
  { id: 'P004', x: 190, y: 180, r: 6, note: '恰好落在内部公共角(k=1 × l=1)' },
  { id: 'P005', x: 750, y: 100, r: 7, note: '压网格上外框与竖格线的 T 形交点(k=8, l=0)' },
  { id: 'P006', x: 910, y: 420, r: 7, note: '压网格右外框与横格线的 T 形交点(k=10, l=4)' },
  {
    id: 'P007',
    x: 510,
    y: 660,
    r: 8,
    note: '双压点: 圆心同时压在样片外框底边、网格底外框与内部竖格线(k=5)交点',
  },
  { id: 'P008', x: 110, y: 660, r: 7, note: '网格左下角(外框角), 圆心同时压样片外框底边' },
  { id: 'P009', x: 910, y: 660, r: 7, note: '网格右下角(外框角), 圆心同时压样片外框底边' },
  { id: 'P010', x: 350, y: 220, r: 6, note: '只压一条内部公共竖线(k=3)' },
  { id: 'P011', x: 470, y: 340, r: 6, note: '只压一条内部公共横线(l=3)' },
  { id: 'P012', x: 700, y: 420, r: 6, note: '只压一条内部公共横线(l=4)' },
  { id: 'P013', x: 880, y: 648, r: 14, note: '圆心在框内, 圆边压住样片外框底边(并越过网格底线)' },
  { id: 'P014', x: 100, y: 300, r: 6, note: '圆心在网格左外框之外, 但仍在样片外框内' },
  { id: 'P015', x: 950, y: 200, r: 7, note: '在样片外框右侧之外, 同时在网格覆盖外' },
];

const cornerScatter = scatter(cornerSpecial, {
  count: 26,
  seed: 20261208,
  xMin: 96,
  xMax: 904,
  yMin: 84,
  yMax: 636,
  rMin: 5,
  rMax: 9,
  minDist: 26,
  idStart: 16,
});

export const CORNER_SAMPLE: Sample = {
  id: 'corner',
  name: '样片一 · 格角对齐',
  tagline: '15 个设计边界点 + 26 个散点; 含格角、公共边与「外框×格线」双压点 P007',
  width: 1000,
  height: 720,
  frame: { x: 70, y: 60, w: 860, h: 600 },
  dots: [...cornerSpecial, ...cornerScatter],
  defaultGrid: { ox: 110, oy: 100, angleDeg: 0, cell: 80, cols: 10, rows: 7 },
  spotlightCell: '5,6',
};

// ---------------------------------------------------------------------------
// 样片二: 跨到框外
//  默认网格: cell=90, 8 列 × 6 行, 原点 (180,100), 旋转 0。
//  竖格线 x = 180 + 90k (k=0..8): 180,270,360,450,540,630,720,810,900
//  横格线 y = 100 + 90l (l=0..6): 100,190,280,370,460,550,640
//  样片外框: x 140..860, y 110..590。
//  末行(r=5)格心 y=595 > 590 -> 8 个格为「超出范围」; 末列格心 x=855 仍在框内。
// ---------------------------------------------------------------------------

const crossSpecial: DotPoint[] = [
  { id: 'P001', x: 852, y: 250, r: 10, note: '圆压样片右框线; 整颗圆仍完整落在网格 C8·R2 内' },
  { id: 'P002', x: 872, y: 350, r: 12, note: '圆心在样片右框外、圆跨框线; 落在网格 C8·R3' },
  { id: 'P003', x: 400, y: 600, r: 12, note: '圆跨样片底框(圆心已在框外); 落在超出范围的末行' },
  { id: 'P004', x: 560, y: 625, r: 12, note: '整颗圆都在样片底框之外; 落在超出范围的末行' },
  { id: 'P005', x: 700, y: 615, r: 8, note: '在样片底框之外; 落在超出范围的末行' },
  { id: 'P006', x: 880, y: 600, r: 10, note: '在样片右下角外; 落在网格右下格(超出范围)' },
  { id: 'P007', x: 858, y: 450, r: 14, note: '圆同时压样片右框并越过网格横格线 y=460(整圆口径不计)' },
  { id: 'P008', x: 450, y: 370, r: 8, note: '恰好落在内部公共角(k=3 × l=3)' },
  { id: 'P009', x: 540, y: 300, r: 7, note: '只压内部公共竖线(k=4)' },
  { id: 'P010', x: 300, y: 150, r: 6, note: '普通格内点 C2·R1' },
  { id: 'P011', x: 250, y: 560, r: 9, note: '圆心在样片框内, 但所在末行格的格心在框外(格状态=超出范围)' },
];

const crossScatter = scatter(crossSpecial, {
  count: 20,
  seed: 771203,
  xMin: 175,
  xMax: 835,
  yMin: 130,
  yMax: 572,
  rMin: 5,
  rMax: 9,
  minDist: 24,
  idStart: 12,
});

export const CROSSFRAME_SAMPLE: Sample = {
  id: 'crossframe',
  name: '样片二 · 跨到框外',
  tagline: '11 个设计点 + 20 个散点; 点跨/越样片外框, 默认网格末行 8 格为超出范围',
  width: 1000,
  height: 720,
  frame: { x: 140, y: 110, w: 720, h: 480 },
  dots: [...crossSpecial, ...crossScatter],
  defaultGrid: { ox: 180, oy: 100, angleDeg: 0, cell: 90, cols: 8, rows: 6 },
  spotlightCell: '7,5',
};

export const SAMPLES: Sample[] = [CORNER_SAMPLE, CROSSFRAME_SAMPLE];

export function getSample(id: string): Sample {
  return SAMPLES.find((s) => s.id === id) ?? CORNER_SAMPLE;
}
