/*
 * 四杆缩放描图架 —— 几何与数据模型
 *
 * 台面坐标系单位 = 毫米(mm)，固定点 O 位于原点。
 *
 * 机构拓扑（四杆构成平行四边形）：
 *   O(固定) --杆1(长 L)-- A = x
 *   A       --杆2(长 l)-- B = x + y
 *   B       --杆3(长 L)-- C = y          (杆3 与杆1 平行等长)
 *   C       --杆4(长 l)-- O              (杆4 与杆2 平行等长)
 *
 * 临摹笔 T 装在杆2(AB) 所在直线上：T = x + t·y
 * 出图笔 Q 装在杆3(BC) 所在直线上：Q = y + k·x
 * 取 t = 1/k 时恒有 Q = k·T —— 三笔位 O/T/Q 共线，出图是临摹关于 O 的 k 倍缩放。
 *
 * 给定 T 与装配侧 branch(±1)，由 |x|=L、|t·y|=t·l 两圆相交解出 x,y，
 * 同一 T 因此有两种杆姿态（肘部在 OT 射线的哪一侧）。
 */

export interface Pt {
  x: number;
  y: number;
}

export const pt = (x: number, y: number): Pt => ({ x, y });
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Pt, s: number): Pt => ({ x: a.x * s, y: a.y * s });
export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const round2 = (n: number): number => Math.round(n * 100) / 100;
export const fmt = (n: number, digits = 1): string => n.toFixed(digits);

/* ---------------- 档位 ---------------- */

export type GearId = 'reduce' | 'zoom1' | 'zoom2';

export interface GearSpec {
  id: GearId;
  /** 档位名称 */
  label: string;
  /** 档位说明 */
  kindLabel: string;
  /** 缩放比 Q = k * T（关于 O） */
  k: number;
  /** 比例文字 */
  ratioText: string;
  /** 杆1/杆3 长度 mm */
  L: number;
  /** 杆2/杆4 长度 mm */
  l: number;
  /** 临摹笔在杆2 上的夹位参数 t（=1/k，保证 Q=kT） */
  t: number;
  /** 换挡接点 C 对应的孔位文字 */
  hole: string;
  holeIndex: number;
  /** 主题色 */
  accent: string;
  /** 浅色 */
  soft: string;
  description: string;
}

export const GEAR_ORDER: GearId[] = ['reduce', 'zoom1', 'zoom2'];

export const GEARS: Record<GearId, GearSpec> = {
  reduce: {
    id: 'reduce',
    label: '缩小档',
    kindLabel: '缩小 0.50×',
    k: 0.5,
    ratioText: '1 : 2',
    L: 130,
    l: 90,
    t: 2,
    hole: '① 号孔',
    holeIndex: 0,
    accent: '#0d9488',
    soft: '#ccfbf1',
    description: '换用短缩设定：出图笔距 O 为临摹笔的 1/2，画出一半大小的稿。',
  },
  zoom1: {
    id: 'zoom1',
    label: '放大一档',
    kindLabel: '放大 1.50×',
    k: 1.5,
    ratioText: '3 : 2',
    L: 110,
    l: 90,
    t: 2 / 3,
    hole: '② 号孔',
    holeIndex: 1,
    accent: '#d97706',
    soft: '#fef3c7',
    description: '中间孔位设定：出图为临摹的 1.5 倍。',
  },
  zoom2: {
    id: 'zoom2',
    label: '放大二档',
    kindLabel: '放大 2.00×',
    k: 2,
    ratioText: '2 : 1',
    L: 100,
    l: 90,
    t: 0.5,
    hole: '③ 号孔',
    holeIndex: 2,
    accent: '#dc2626',
    soft: '#fee2e2',
    description: '长臂孔位设定：出图为临摹的 2 倍，杆系展开最大。',
  },
};

/* ---------------- 可达域与机构解算 ---------------- */

export type Branch = 1 | -1;

export interface ReachInfo {
  /** T = x + t y 中 t·y 的长度 */
  M: number;
  /** 可达环的内半径 */
  min: number;
  /** 可达环的外半径 */
  max: number;
}

export function reachInfo(g: GearSpec): ReachInfo {
  const M = g.t * g.l;
  return { M, min: Math.abs(g.L - M), max: g.L + M };
}

/** 把任意鼠标位置夹到当前档位的可达环上，返回实际笔位与是否被边界截断 */
export function clampToReach(g: GearSpec, p: Pt): { p: Pt; clamped: boolean } {
  const { min, max } = reachInfo(g);
  const d = Math.hypot(p.x, p.y);
  if (d < 1e-9) {
    return { p: { x: min === 0 ? 1 : min, y: 0 }, clamped: min > 1e-9 };
  }
  if (d > max) return { p: mul(p, max / d), clamped: true };
  if (d < min) return { p: mul(p, min / d), clamped: true };
  return { p: { x: p.x, y: p.y }, clamped: false };
}

export interface Config {
  gear: GearSpec;
  /** 实际临摹笔位（已夹到可达域） */
  T: Pt;
  /** 鼠标想去的位置（原始输入） */
  raw: Pt;
  clamped: boolean;
  branch: Branch;
  O: Pt;
  A: Pt; // = x，杆1/杆2 接点
  B: Pt; // = x + y，杆2/杆3 接点
  C: Pt; // = y，杆3/杆4 接点（换挡接点）
  Q: Pt; // 出图笔 = k*T
  x: Pt;
  y: Pt;
  reach: ReachInfo;
}

/**
 * 由临摹笔目标位 rawT 解算整套杆系。
 * branch=+1/-1 选择两圆相交的两个交点（两种杆姿态）。
 */
export function solveConfig(g: GearSpec, rawT: Pt, branch: Branch): Config {
  const { p: T, clamped } = clampToReach(g, rawT);
  const reach = reachInfo(g);
  const d = Math.max(Math.hypot(T.x, T.y), 1e-6);
  const ez: Pt = { x: T.x / d, y: T.y / d };
  const ep: Pt = { x: -ez.y, y: ez.x }; // OT 方向逆时针 90°

  // z = T = x + w，w = t·y，|x|=L，|w|=M
  const alpha = (g.L * g.L + d * d - reach.M * reach.M) / (2 * d);
  let h2 = g.L * g.L - alpha * alpha;
  if (h2 < 0) h2 = 0; // 数值保护
  const h = Math.sqrt(h2);
  const beta = branch * h;

  const x: Pt = { x: alpha * ez.x + beta * ep.x, y: alpha * ez.y + beta * ep.y };
  const w = sub(T, x);
  const y: Pt = mul(w, 1 / g.t);
  const Q: Pt = add(y, mul(x, g.k)); // = k*T

  return { gear: g, T, raw: rawT, clamped, branch, O: pt(0, 0), A: x, B: add(x, y), C: y, Q, x, y, reach };
}

/** 另一姿态的配置（用于虚影对比） */
export function solveAlternate(g: GearSpec, rawT: Pt, branch: Branch): Config {
  return solveConfig(g, rawT, (branch * -1) as Branch);
}

/* ---------------- 笔迹 / 草稿数据 ---------------- */

export interface TracePoint {
  /** 临摹笔采样位（台面 mm 坐标） */
  t: Pt;
  /** 对应的出图笔位（记录当时档位解算结果，存档后不受换档影响） */
  q: Pt;
}

export interface Stroke {
  id: string;
  /** 记录这段线时的档位（每段线属于一次落笔） */
  gearId: GearId;
  k: number;
  points: TracePoint[];
}

export interface Draft {
  id: string;
  name: string;
  gearId: GearId;
  k: number;
  createdAt: number;
  strokes: Stroke[];
}

export interface BoundaryMark {
  id: string;
  desired: Pt;
  actual: Pt;
}

export interface CustomPair {
  id: string;
  aId: string;
  bId: string;
}

let seq = 0;
export const uid = (prefix = 'id'): string => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

/* ---------------- 底图：带折角 + 分开的短笔画 ---------------- */

export interface SamplePoint {
  id: string;
  label: string;
  p: Pt;
  /** 是否折角顶点（便于样式区分） */
  corner?: boolean;
}

/** 底图的每一笔（临摹纸面上的原始线稿），坐标单位 mm，全部落在三档公共可达环内 */
export const BASE_STROKES: { id: string; label: string; points: Pt[] }[] = [
  {
    id: 'base-main',
    label: '折角主线',
    points: [pt(72, 24), pt(104, 24), pt(104, -10), pt(136, -10), pt(136, 18)],
  },
  { id: 'base-short-1', label: '短笔画一', points: [pt(80, -30), pt(100, -30)] },
  { id: 'base-short-2', label: '短笔画二', points: [pt(118, -34), pt(134, -18)] },
  { id: 'base-short-3', label: '短笔画三', points: [pt(92, 40), pt(108, 40)] },
];

export const SAMPLES: SamplePoint[] = [
  { id: 's1', label: 'A · 主线起点', p: pt(72, 24) },
  { id: 's2', label: 'B · 第一折角', p: pt(104, 24), corner: true },
  { id: 's3', label: 'C · 第二折角', p: pt(104, -10), corner: true },
  { id: 's4', label: 'D · 第三折角', p: pt(136, -10), corner: true },
  { id: 's5', label: 'E · 主线终点', p: pt(136, 18) },
  { id: 's6', label: 'F · 首段中点', p: pt(88, 24) },
  { id: 's7', label: 'G · 中段中点', p: pt(120, -10) },
  { id: 's8', label: 'H · 短划一起点', p: pt(80, -30) },
  { id: 's9', label: 'I · 短划一终点', p: pt(100, -30) },
  { id: 's10', label: 'J · 短划二起点', p: pt(118, -34) },
  { id: 's11', label: 'K · 短划二终点', p: pt(134, -18) },
  { id: 's12', label: 'L · 短划三起点', p: pt(92, 40) },
  { id: 's13', label: 'M · 短划三终点', p: pt(108, 40) },
];

export const sampleById = (id: string): SamplePoint => {
  const s = SAMPLES.find((x) => x.id === id);
  if (!s) throw new Error(`unknown sample ${id}`);
  return s;
};

/** 预置测距组（至少两组；这里给五组） */
export const PRESET_PAIRS: { id: string; aId: string; bId: string; label: string }[] = [
  { id: 'p1', aId: 's1', bId: 's2', label: '折角主线 首横段' },
  { id: 'p2', aId: 's3', bId: 's4', label: '折角主线 中横段' },
  { id: 'p3', aId: 's2', bId: 's3', label: '折角主线 折角竖段' },
  { id: 'p4', aId: 's8', bId: 's9', label: '短笔画一' },
  { id: 'p5', aId: 's10', bId: 's11', label: '短笔画二（斜）' },
];

export interface PairMeasure {
  a: SamplePoint;
  b: SamplePoint;
  qa: Pt;
  qb: Pt;
  dIn: number;
  dOut: number;
  ratio: number;
}

/** 计算一组采样点在当前档位下的输入/输出距离与比例 */
export function measureSamplePair(aId: string, bId: string, k: number): PairMeasure {
  const a = sampleById(aId);
  const b = sampleById(bId);
  const qa = mul(a.p, k);
  const qb = mul(b.p, k);
  const dIn = dist(a.p, b.p);
  const dOut = dist(qa, qb);
  return { a, b, qa, qb, dIn, dOut, ratio: dIn > 1e-9 ? dOut / dIn : 0 };
}

/* ---------------- 包围盒 / 视图 ---------------- */

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  w: number;
  h: number;
}

export function boundsOf(points: Pt[], pad = 0): Bounds | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
}

export function viewBoxOf(b: Bounds, minSize = 120): string {
  let { minX, minY, w, h } = b;
  if (w < minSize) {
    const cx = minX + w / 2;
    w = minSize;
    minX = cx - w / 2;
  }
  if (h < minSize) {
    const cy = minY + h / 2;
    h = minSize;
    minY = cy - h / 2;
  }
  return `${round2(minX)} ${round2(minY)} ${round2(w)} ${round2(h)}`;
}

/** 台面全景固定视窗（mm 坐标，覆盖三档最大展开与纸张/标注） */
export const TABLE_VIEWBOX = '-350 -330 700 660';

/** 底图纸面 bounds（含留白） */
export const TEMPLATE_PAPER: Bounds = { minX: 52, minY: -54, maxX: 156, maxY: 60, w: 104, h: 114 };

export function gearPaper(g: GearSpec): Bounds {
  // 出图纸是原稿纸关于 O 的 k 倍位似
  return {
    minX: TEMPLATE_PAPER.minX * g.k,
    minY: TEMPLATE_PAPER.minY * g.k,
    maxX: TEMPLATE_PAPER.maxX * g.k,
    maxY: TEMPLATE_PAPER.maxY * g.k,
    w: TEMPLATE_PAPER.w * g.k,
    h: TEMPLATE_PAPER.h * g.k,
  };
}

export function strokeQPoints(strokes: Stroke[]): Pt[] {
  const out: Pt[] = [];
  for (const s of strokes) for (const p of s.points) out.push(p.q);
  return out;
}

export function strokeTPoints(strokes: Stroke[]): Pt[] {
  const out: Pt[] = [];
  for (const s of strokes) for (const p of s.points) out.push(p.t);
  return out;
}

/* ---------------- SVG 导出 ---------------- */

export interface ExportSource {
  name: string;
  gearId?: GearId;
  k: number;
  ratioText?: string;
  strokes: Stroke[];
  /** 笔迹颜色（与画面一致：当前新稿红、存档旧稿紫） */
  color?: string;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 粗估文本宽度（mm 单位下的用户单位） */
function svgTextWidth(text: string, fontSize: number): number {
  let w = 0;
  for (const ch of text) w += /[一-鿿　-〿＀-￯]/.test(ch) ? fontSize : fontSize * 0.56;
  return w;
}

/**
 * 生成可独立打开的 SVG：
 * - 坐标单位即毫米（viewBox 1 单位 = 1mm，width/height 以 mm 给出）；
 * - 每一段落笔线对应一个 <path>/<circle>，d 坐标与画面完全一致；
 * - 画布自动留出标题与比例尺空间，不裁剪；内含毫米比例尺，可直接量实际大小。
 */
export function buildOutputSvg(src: ExportSource): string {
  const qs = strokeQPoints(src.strokes);
  const sb = boundsOf(qs, 0);
  if (!sb) throw new Error('没有可导出的出图笔迹');
  const color = src.color ?? '#dc2626';
  const ratioText = src.ratioText ?? `${src.k.toFixed(2)}×`;
  const now = new Date();
  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const fullTitle = `四杆缩放描图架 · 出图笔迹 · ${src.name} · 档位比例 ${ratioText}（k=${src.k}）`;
  const caption = `出图笔迹 ${ratioText} · k=${src.k} · ${src.strokes.length} 段`;

  const SIDE = 16; // 左右边距 mm
  const TOP = 28; // 顶部说明文字预留带
  const BOTTOM = 36; // 底部比例尺预留带
  const barLen = sb.w >= 60 ? 50 : 20;
  const capFs = 9;
  const capW = svgTextWidth(caption, capFs);
  const labelW = svgTextWidth('比例尺', 7);

  let x0 = sb.minX - SIDE;
  let y0 = sb.minY - TOP;
  let x1 = sb.maxX + SIDE;
  const y1 = sb.maxY + BOTTOM;
  // 顶部说明文字宽度
  x1 = Math.max(x1, x0 + 10 + capW + 12);
  // 左下角比例尺胶囊的右缘
  const barX = x0 + 10;
  x1 = Math.max(x1, barX + barLen + labelW + 26);

  const vbX = round2(x0);
  const vbY = round2(y0);
  const W = round2(x1 - x0);
  const H = round2(y1 - y0);
  const capX = round2(x0 + 10);
  const capY = round2(y0 + 15);
  const barY = round2(y1 - 14);
  const pillW = round2(barLen + 8 + labelW + 18);

  const segments = src.strokes
    .map((s, i) => {
      if (s.points.length === 0) return '';
      if (s.points.length === 1) {
        const p = s.points[0].q;
        return `  <circle id="segment-${i + 1}" data-segment="${i + 1}" cx="${p.x.toFixed(3)}" cy="${p.y.toFixed(3)}" r="1.9" fill="${color}"/>`;
      }
      const d = s.points
        .map((p, j) => `${j === 0 ? 'M' : 'L'} ${p.q.x.toFixed(3)} ${p.q.y.toFixed(3)}`)
        .join(' ');
      return `  <path id="segment-${i + 1}" data-segment="${i + 1}" d="${d}" fill="none" stroke="${color}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .filter(Boolean)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" version="1.1"
     width="${W}mm" height="${H}mm" viewBox="${vbX} ${vbY} ${W} ${H}"
     role="img" aria-label="${esc(fullTitle)}">
  <title>${esc(fullTitle)}</title>
  <desc>由四杆缩放描图架示意页导出。SVG 用户单位与毫米 1:1（width/height 以 mm 计），共 ${src.strokes.length} 个落笔段；坐标与页面画面一致。导出日期 ${stamp}。</desc>
  <rect x="${vbX}" y="${vbY}" width="${W}" height="${H}" fill="#ffffff"/>
  <text x="${capX}" y="${capY}" font-family="Helvetica, Arial, sans-serif" font-size="${capFs}" font-weight="700" fill="#334155">${esc(caption)}</text>
  <g id="output-strokes" shape-rendering="geometricPrecision">
${segments}
  </g>
  <g id="scale-bar" transform="translate(${round2(barX)} ${barY})">
    <rect x="-8" y="-16" width="${pillW}" height="24" rx="4" fill="#ffffff" stroke="#e2e8f0" stroke-width="0.6"/>
    <line x1="0" y1="0" x2="${barLen}" y2="0" stroke="#0f172a" stroke-width="1.4"/>
    <line x1="0" y1="-4" x2="0" y2="4" stroke="#0f172a" stroke-width="1.4"/>
    <line x1="${barLen}" y1="-4" x2="${barLen}" y2="4" stroke="#0f172a" stroke-width="1.4"/>
    <text x="${barLen / 2}" y="-5.5" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="7.5" fill="#0f172a">${barLen} mm</text>
    <text x="${barLen + 8}" y="2.5" font-family="Helvetica, Arial, sans-serif" font-size="7" fill="#64748b">比例尺</text>
  </g>
</svg>
`;
}

export function downloadSvg(svg: string, filename: string): void {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
