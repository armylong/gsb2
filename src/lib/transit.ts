export const STAR_RADIUS = 1;
export const TIME_HALF = 3;
export const SAMPLE_COUNTS = [6, 8, 12, 16, 24, 40, 60, 90, 120, 180, 240] as const;
export const PARAM_RANGE = {
  r: { min: 0.1, max: 0.6, step: 0.01 },
  b: { min: 0, max: 1.7, step: 0.01 },
  v: { min: 0.8, max: 2.4, step: 0.01 },
  t0: { min: -0.6, max: 0.6, step: 0.01 },
} as const;

const EPS = 1e-9;

export interface SceneParams {
  /** 行星半径，单位 = 恒星半径 */
  r: number;
  /** 轨迹到星心的最近距离（碰撞参数），单位 = 恒星半径 */
  b: number;
  /** 通过速度，单位 = 恒星半径 / 时间 */
  v: number;
  /** 最接近星心的时刻 */
  t0: number;
}

export interface SamplePoint {
  t: number;
  flux: number;
  covered: number;
}

export interface ContactEvent {
  key: "t1" | "t2" | "t3" | "t4";
  label: string;
  time: number;
  /** 该阶段是否存在 */
  exists: boolean;
  /** 两个阶段在同一瞬间合并（内切/外切） */
  merged?: boolean;
  /** 事件在固定时间窗口内 */
  inWindow: boolean;
}

export type TransitStatus = "miss" | "grazing" | "full";

export interface Geometry {
  status: TransitStatus;
  /** 外切：b = 1 + r，只在一点相触；内切：b = 1 - r，全入与始出合并 */
  tangency: "external" | "internal" | null;
  /** 行星中心在星面之外 */
  centerOutside: boolean;
  /** 至少一部分行星边缘在星面之外 */
  limbOutside: boolean;
  /** 行星半径比恒星大（本页 slider 不产生，保留公式通用性） */
  planetBigger: boolean;
  contacts: ContactEvent[];
  firstContact: number | null;
  lastContact: number | null;
  closestTime: number;
  /** 最近距离处的遮挡比例（几何上预计的最深） */
  maxCovered: number;
  /** 几何上预计的最大亮度下降 */
  maxDepth: number;
  /** 初触时行星中心离星心的距离，R* */
  contactDistance: number;
  /** 初触时行星中心横坐标，R* */
  contactX: number;
}

export interface FrozenRef {
  params: SceneParams;
  n: number;
  /** 建立参照时所在练习的中文名 */
  origin: string;
}

export type AlignMode = "time" | "midpoint";

export interface ExerciseState {
  params: SceneParams;
  n: number;
  ref: FrozenRef | null;
  align: AlignMode;
  t: number;
}

export interface ExercisePreset {
  id: string;
  title: string;
  short: string;
  note: string;
  params: SceneParams;
  n: number;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** 两个圆的重叠面积，圆心距 d，行星半径 r，恒星半径 1。 */
export function overlapArea(d: number, r: number): number {
  const dist = Math.abs(d);
  const planetArea = Math.PI * r * r;
  if (r <= 0) return 0;
  if (dist >= 1 + r) return 0;
  if (r >= 1) {
    if (dist <= r - 1) return Math.PI;
  } else if (dist <= 1 - r) {
    return planetArea;
  }
  const a1 = clamp((dist * dist + r * r - 1) / (2 * dist * r), -1, 1);
  const a2 = clamp((dist * dist + 1 - r * r) / (2 * dist), -1, 1);
  const product =
    (-dist + r + 1) * (dist + r - 1) * (dist - r + 1) * (dist + r + 1);
  const lens =
    r * r * Math.acos(a1) +
    Math.acos(a2) -
    0.5 * Math.sqrt(Math.max(0, product));
  return clamp(lens, 0, Math.min(Math.PI, planetArea));
}

/** 遮挡比例 = 重叠面积 / 星面面积。 */
export function coveredFraction(d: number, r: number): number {
  return overlapArea(d, r) / Math.PI;
}

/** 给定时刻的相对亮度；均匀亮度星面模型。 */
export function fluxAt(params: SceneParams, t: number): number {
  const x = params.v * (t - params.t0);
  return 1 - coveredFraction(Math.hypot(x, params.b), params.r);
}

export function coveredAt(params: SceneParams, t: number): number {
  const x = params.v * (t - params.t0);
  return coveredFraction(Math.hypot(x, params.b), params.r);
}

export function planetX(params: SceneParams, t: number): number {
  return params.v * (t - params.t0);
}

export function getGeometry(params: SceneParams): Geometry {
  const { r, b, v, t0 } = params;
  const planetBigger = r > 1;
  const outer = 1 + r;
  const inner = Math.abs(1 - r);
  const external = Math.abs(b - outer) <= EPS;
  const internal = r < 1 && Math.abs(b - inner) <= EPS;

  let status: TransitStatus;
  if (b > outer + EPS) status = "miss";
  else if (b > inner + EPS) status = "grazing";
  else status = "full";

  const hasContact = status !== "miss";
  const contactDistance = outer;
  const contactX = Math.sqrt(Math.max(0, outer * outer - b * b));
  const fullX = Math.sqrt(Math.max(0, inner * inner - b * b));

  const firstContact = hasContact ? t0 - contactX / v : null;
  const lastContact = hasContact ? t0 + contactX / v : null;

  // 完整经过且不内切时，才有“全入 -> 始出”的平坦段；内切时两点合并到 t0。
  const flatBottom = status === "full" && !internal;
  const firstFull = flatBottom ? t0 - fullX / v : null;
  const lastFull = flatBottom ? t0 + fullX / v : null;

  const contacts: ContactEvent[] = [
    {
      key: "t1",
      label: external ? "初触 = 末触" : "初触",
      time: hasContact ? (firstContact as number) : NaN,
      exists: hasContact,
      merged: external,
      inWindow: hasContact && Math.abs((firstContact as number) - t0) <= TIME_HALF,
    },
    {
      key: "t2",
      label: internal ? "全入 = 始出" : "全入",
      time: flatBottom ? (firstFull as number) : t0,
      exists: flatBottom || internal,
      merged: internal,
      inWindow: flatBottom
        ? Math.abs((firstFull as number) - t0) <= TIME_HALF
        : status === "full",
    },
    {
      key: "t3",
      label: "始出",
      time: flatBottom ? (lastFull as number) : NaN,
      exists: flatBottom,
      merged: internal,
      inWindow: flatBottom && Math.abs((lastFull as number) - t0) <= TIME_HALF,
    },
    {
      key: "t4",
      label: "末触",
      time: hasContact ? (lastContact as number) : NaN,
      exists: hasContact,
      merged: external,
      inWindow: hasContact && Math.abs((lastContact as number) - t0) <= TIME_HALF,
    },
  ];

  const centerOutside = b > 1;
  const limbOutside = r < 1 ? b > 1 - r : true;
  const maxCovered = coveredFraction(b, r);

  return {
    status,
    tangency: external ? "external" : internal ? "internal" : null,
    centerOutside,
    limbOutside,
    planetBigger,
    contacts,
    firstContact,
    lastContact,
    closestTime: t0,
    maxCovered,
    maxDepth: maxCovered,
    contactDistance,
    contactX,
  };
}

export function statusText(g: Geometry): string {
  if (g.status === "miss") return "未接触 · 没有凌星";
  if (g.status === "full") return "完整经过 · 行星全部进入星面";
  if (g.tangency === "external") return "恰好相切 · 仅在一点相触";
  return g.centerOutside
    ? "擦过 · 行星中心在星面外"
    : "擦过 · 行星部分在星面外";
}

export function statusShort(g: Geometry): string {
  if (g.status === "miss") return "未接触";
  if (g.status === "full") return "完整经过";
  if (g.tangency === "external") return "恰好相切";
  return "擦过";
}

export function sampleScene(params: SceneParams, n: number): SamplePoint[] {
  const count = Math.max(2, Math.round(n));
  const points: SamplePoint[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = -TIME_HALF + (2 * TIME_HALF * i) / (count - 1);
    points.push({
      t,
      flux: fluxAt(params, t),
      covered: coveredAt(params, t),
    });
  }
  return points;
}

export interface SamplingResult {
  samples: SamplePoint[];
  /** 采样点里最深的那个 */
  deepest: SamplePoint;
  deepestGeometric: { t: number; flux: number; covered: number };
  /** 采样漏掉的最深，单位：亮度百分点 (pp) */
  missedDepthPp: number;
  /** 采样最深点与几何最深时刻的间隔 */
  closestSampleGap: number;
  spacing: number;
}

export function evaluateSampling(params: SceneParams, n: number): SamplingResult {
  const samples = sampleScene(params, n);
  let deepest = samples[0];
  for (const p of samples) if (p.flux < deepest.flux) deepest = p;
  const covered = coveredFraction(params.b, params.r);
  const deepestGeometric = {
    t: params.t0,
    flux: 1 - covered,
    covered,
  };
  const missedDepthPp = Math.max(0, (covered - deepest.covered) * 100);
  const closestSampleGap = Math.abs(deepest.t - params.t0);
  const spacing = (2 * TIME_HALF) / (samples.length - 1);
  return { samples, deepest, deepestGeometric, missedDepthPp, closestSampleGap, spacing };
}

export function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function fmt(x: number, digits = 4): string {
  return Number.isFinite(x) ? x.toFixed(digits) : "";
}

function fmtTime(x: number | null): string {
  return x === null || !Number.isFinite(x) ? "" : x.toFixed(4);
}

function geometryLines(params: SceneParams, g: Geometry, indent = "# "): string[] {
  const eventLine = (c: ContactEvent) => {
    const state = !c.exists
      ? "无此阶段"
      : c.merged
        ? "与相邻时刻重合"
        : c.inWindow
          ? "窗口内"
          : "窗口外";
    return `${indent}${c.label} ${c.key},${fmtTime(c.exists ? c.time : null)},${state}`;
  };
  return [
    `${indent}行星半径 r (R*),${fmt(params.r)}`,
    `${indent}最近距离 b (R*),${fmt(params.b)}`,
    `${indent}通过速度 v (R*/t),${fmt(params.v)}`,
    `${indent}最接近时刻 t0 (t),${fmt(params.t0)}`,
    `${indent}几何判定,${statusText(g)}`,
    `${indent}初触时圆心距 1+r (R*),${fmt(g.contactDistance)}`,
    `${indent}最近距离处遮挡比例,${fmt(g.maxCovered, 6)}`,
    `${indent}几何最深时刻 t0,${fmtTime(g.closestTime)}`,
    eventLine(g.contacts[0]),
    eventLine(g.contacts[1]),
    eventLine(g.contacts[2]),
    eventLine(g.contacts[3]),
  ];
}

export function buildCsv(args: {
  title: string;
  params: SceneParams;
  n: number;
  samples: SamplePoint[];
  geometry: Geometry;
  sampling: SamplingResult;
  ref: FrozenRef | null;
  align: AlignMode;
  shift: number;
  exportedAt?: Date;
}): string {
  const { title, params, n, samples, geometry, sampling, ref, align, shift } = args;
  const now = args.exportedAt ?? new Date();
  const lines: string[] = [
    "# 凌星亮度取样表",
    `# 练习,${csvEscape(title)}`,
    `# 导出时间,${now.toISOString()}`,
    "# 时间窗口,[-3, 3]",
    "# 模型,均匀亮度星面; 遮挡比例 = 两圆重叠面积 / 星面面积; 相对亮度 = 1 - 遮挡比例",
    "# 复原说明,恒星半径取 1 R*; 坐标单位均为恒星半径; 轨迹 y = b, x = v(t - t0)",
    "#",
    "# 当前曲线",
    `# 采样点数 N,${n}`,
    ...geometryLines(params, geometry),
    `# 采样漏掉的最深,${fmt(sampling.missedDepthPp, 4)} pp`,
    `# 采样最深时刻,${fmtTime(sampling.deepest.t)}`,
    `# 采样最深遮挡比例,${fmt(sampling.deepest.covered, 6)}`,
    "#",
    "# 参照曲线",
  ];

  if (ref) {
    const rg = getGeometry(ref.params);
    lines.push(
      `# 参照来源练习,${csvEscape(ref.origin)}`,
      `# 参照采样点数 N,${ref.n}`,
      `# 对齐方式,${align === "midpoint" ? "各自最暗时刻对齐" : "同一时间基准"}`,
      `# 时间平移,${fmt(shift, 4)}`,
      ...geometryLines(ref.params, rg),
    );
  } else {
    lines.push("# 无");
  }

  lines.push(
    "#",
    "# 列说明",
    "# series: current=当前曲线, reference=冻结参照",
    "# t: 该曲线自身的采样时刻; plotted_t: 映射到当前时间轴后的时刻",
    "# flux: 相对亮度; covered: 被遮住的星面比例; depth_percent: 亮度下降百分点",
    "#",
    "series,t,plotted_t,flux,covered_fraction,depth_percent,in_transit",
  );

  const rows: string[] = [];
  for (const p of samples) {
    rows.push(
      ["current", fmtTime(p.t), fmtTime(p.t), fmt(p.flux, 6), fmt(p.covered, 6), fmt(p.covered * 100, 4), p.covered > 0 ? 1 : 0].join(","),
    );
  }
  if (ref) {
    const refSamples = sampleScene(ref.params, ref.n);
    for (const p of refSamples) {
      rows.push(
        ["reference", fmtTime(p.t), fmtTime(p.t + shift), fmt(p.flux, 6), fmt(p.covered, 6), fmt(p.covered * 100, 4), p.covered > 0 ? 1 : 0].join(","),
      );
    }
  }

  return lines.join("\n") + "\n" + rows.join("\n") + "\n";
}

export const PRESETS: ExercisePreset[] = [
  {
    id: "central",
    title: "完整经过 · 近中心",
    short: "中心凌日",
    note: "行星整颗进入星面：先初触、再全入，最低处有一段平底，然后始出、末触。遮挡比例先增后减。",
    params: { r: 0.45, b: 0.08, v: 1.2, t0: 0 },
    n: 120,
  },
  {
    id: "offset",
    title: "完整经过 · 偏一条",
    short: "偏心凌日",
    note: "轨迹偏离星心，遮挡变浅、历时变短；仍有全入/始出，但平底变窄，四个接触时刻靠得更近。",
    params: { r: 0.35, b: 0.55, v: 1.0, t0: 0.2 },
    n: 90,
  },
  {
    id: "grazing",
    title: "擦过 · 行星一部分出界",
    short: "部分出界",
    note: "行星中心已在星面外（b > 1 R*），却仍有一段圆弧压进星面。只有一片很薄的边缘被遮住，读数从 0 连续爬升、再连续回到 0。",
    params: { r: 0.4, b: 1.15, v: 0.9, t0: 0 },
    n: 120,
  },
  {
    id: "tangent",
    title: "恰好相切 · 只碰到一点",
    short: "恰好相切",
    note: "b = 1 + r：初触与末触合并为同一瞬间，全入/始出不存在。最大遮挡在数学上为零，曲线应保持一条水平线而不是跳变。",
    params: { r: 0.3, b: 1.3, v: 1.0, t0: 0 },
    n: 120,
  },
  {
    id: "miss",
    title: "根本没碰到",
    short: "未接触",
    note: "b > 1 + r，整条曲线贴着 1.0；不应出现任何“初触”标记。",
    params: { r: 0.2, b: 1.45, v: 1.2, t0: 0 },
    n: 100,
  },
  {
    id: "coarse",
    title: "采样过粗 · 漏掉最深处",
    short: "粗采样 + 参照",
    note: "N = 6 的固定网格恰好没有落在星心附近；测到的最深值比几何预测浅一截。右侧已叠加同几何的加密参照，改动当前场景不会影响它。",
    params: { r: 0.5, b: 0.03, v: 1.2, t0: 0 },
    n: 6,
  },
  {
    id: "grazing-coarse",
    title: "擦过 + 粗采样 · 读数几乎看不见",
    short: "擦边粗采样",
    note: "很浅的凌星（最深只有几个 pp）遇到很稀的采样，峰值极易被整点跨过；把采样点数调大才看得清。",
    params: { r: 0.4, b: 1.22, v: 1.0, t0: 0 },
    n: 8,
  },
  {
    id: "fine",
    title: "复原 · 加密采样找回峰值",
    short: "加密对照",
    note: "与粗采样同样的几何条件，只把 N 提到 240；采样最深应贴近几何最深。",
    params: { r: 0.5, b: 0.03, v: 1.2, t0: 0 },
    n: 240,
  },
];

export function defaultStateFor(preset: ExercisePreset): ExerciseState {
  return {
    params: { ...preset.params },
    n: preset.n,
    ref: null,
    align: "time",
    // 时间窗口只有 ±3；如果一道练习的最接近时刻落到窗口外，就从窗口内可见的位置开始。
    t: Math.abs(preset.params.t0) > TIME_HALF
      ? Math.max(-TIME_HALF, Math.min(TIME_HALF, preset.params.t0))
      : preset.params.t0,
  };
}

export function isNum(x: unknown, lo: number, hi: number): x is number {
  return typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
}

export function clampParams(input: Partial<SceneParams>, base: SceneParams): SceneParams {
  return {
    r: isNum(input.r, PARAM_RANGE.r.min, PARAM_RANGE.r.max) ? input.r : base.r,
    b: isNum(input.b, PARAM_RANGE.b.min, PARAM_RANGE.b.max) ? input.b : base.b,
    v: isNum(input.v, PARAM_RANGE.v.min, PARAM_RANGE.v.max) ? input.v : base.v,
    t0: isNum(input.t0, PARAM_RANGE.t0.min, PARAM_RANGE.t0.max) ? input.t0 : base.t0,
  };
}

export function clampTime(t: number): number {
  return Number.isFinite(t) ? clamp(t, -TIME_HALF, TIME_HALF) : 0;
}

export function chooseSampleCount(n: number): number {
  let best: number = SAMPLE_COUNTS[0];
  let bestGap = Infinity;
  for (const c of SAMPLE_COUNTS) {
    const gap = Math.abs(c - n);
    if (gap < bestGap) {
      best = c;
      bestGap = gap;
    }
  }
  return best;
}

export function sampleGridIndex(n: number): number {
  const idx = (SAMPLE_COUNTS as readonly number[]).indexOf(n);
  if (idx >= 0) return idx;
  let best = 0;
  for (let i = 0; i < SAMPLE_COUNTS.length; i += 1) {
    if (Math.abs(SAMPLE_COUNTS[i] - n) < Math.abs(SAMPLE_COUNTS[best] - n)) best = i;
  }
  return best;
}

export function formatNumber(x: number, digits = 2): string {
  return Number.isFinite(x) ? x.toFixed(digits) : "—";
}

export function formatTime(x: number | null, digits = 3): string {
  if (x === null || !Number.isFinite(x)) return "—";
  const shown = Math.abs(x) < 10 ** (-digits) / 2 ? 0 : x;
  return shown.toFixed(digits);
}

export function formatSignedTime(x: number | null, digits = 3): string {
  if (x === null || !Number.isFinite(x)) return "—";
  const v = formatTime(x, digits);
  return v.startsWith("-") ? `−${v.slice(1)}` : `+${v}`;
}

export function formatPercent(x: number, digits = 2): string {
  return `${(x * 100).toFixed(digits)}%`;
}
