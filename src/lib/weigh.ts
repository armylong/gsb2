/**
 * 色泥称量练习 —— 核心领域逻辑（纯函数，无 React 依赖，可单测）。
 *
 * 约定：
 * - 所有克数在内部以 number 计算，展示层负责格式化；落格运算以「格」为整数单位。
 * - 补差规则（固定、可复现）：
 *   1) 每色理论克数 / 最小刻度 = 理论格数 t_i；基准格数 b_i = floor(t_i)；
 *   2) 目标总重按刻度半入取整得到目标格数 N，剩余待补格数 L = N - Σ b_i；
 *   3) 把 L 个整格逐格分给「小数余数 f_i 最大」的颜色；余数相同（含正好半格）
 *      时严格按配方中颜色的固定顺序（order 升序）分配；每色至多补 1 格；
 *   4) 补差过程逐格记录，最后一格的归属显式给出。
 */

export const TIE_EPS = 1e-6;
const FLOAT_EPS = 1e-9;

/* ---------------------------------- 类型 ---------------------------------- */

export interface ClayColorDef {
  id: string;
  name: string;
  /** 展示用色 */
  hex: string;
  /** 配方份数（正整数/正数） */
  portions: number;
  /** 这批练习开始时的材料库存总量（克，剩余材料上限） */
  stockGrams: number;
}

export type AnchorKind = 'total' | 'color';

/** 固定项：固定目标总重，或固定某一种色泥的克数，其余按比例推导 */
export interface AnchorSpec {
  kind: AnchorKind;
  /** 被固定项的克数 */
  grams: number;
  /** kind === 'color' 时被固定的颜色 id */
  colorId?: string;
}

export interface PracticeConfig {
  colors: ClayColorDef[];
  /** 秤的最小刻度（克/格） */
  stepGrams: number;
  anchor: AnchorSpec;
}

export interface SheetRow {
  colorId: string;
  order: number;
  portions: number;
  /** 按比例得到的理论克数 */
  theoryGrams: number;
  /** 理论格数 = theoryGrams / step */
  theoryTicks: number;
  /** 向下取整的基准格数 */
  floorTicks: number;
  /** 格数小数余数 [0,1) */
  frac: number;
  /** 是否正好落在半格（余数 ≈ 0.5） */
  exactHalf: boolean;
  /** 最终实称格数 */
  ticks: number;
  /** 最终实称克数 = ticks * step */
  grams: number;
  /** 是否分到了补差格 */
  extraGrid: boolean;
  /** 实称 - 理论（克） */
  deltaGrams: number;
}

export interface GridAssignment {
  /** 第几格补差（从 1 开始，即「最后一格」的序号） */
  gridNo: number;
  colorId: string;
  frac: number;
  exactHalf: boolean;
  /** 与该格获得者余数相同的其它颜色 id（触发固定顺序裁决） */
  tieColorIds: string[];
}

export interface WeighSheet {
  id: string;
  createdAt: number;
  stepGrams: number;
  anchor: AnchorSpec;
  /** 解析固定项后得到的理论目标总重 */
  targetGrams: number;
  portionTotal: number;
  /** 目标格数 N = 半入取整(targetGrams / step) */
  targetTicks: number;
  /** 刻度对齐后的合计克数 N * step */
  alignedGrams: number;
  /** 目标本身不在格线上时 targetGrams - alignedGrams（带符号） */
  offGridDeltaGrams: number;
  targetOnGrid: boolean;
  rows: SheetRow[];
  assignments: GridAssignment[];
  /** 最后一格分给的颜色；无需补差时为 null */
  lastGridColorId: string | null;
  sumGrams: number;
  balanced: boolean;
}

/** 连续加料日志的一笔：记录秤面累计读数（去皮后，克） */
export interface LogStep {
  id: string;
  colorId: string;
  cumGrams: number;
}

export interface SheetSnapshot {
  id: string;
  at: number;
  label: string;
  sheet: WeighSheet;
}

export interface ScaleChangeRecord {
  id: string;
  at: number;
  fromStep: number;
  toStep: number;
  beforeSnapshotId: string | null;
  afterSnapshotId: string | null;
  undone: boolean;
}

export type TabId = 'recipe' | 'continuous';

export interface PracticeState {
  config: PracticeConfig;
  log: LogStep[];
  archive: SheetSnapshot[];
  scaleChange: ScaleChangeRecord | null;
  activeTab: TabId;
  sampleTag: string | null;
}

/* --------------------------------- 工具函数 --------------------------------- */

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 正数半入取整（四舍五入），用于格数 */
export function roundHalfUp(x: number): number {
  return Math.floor(x + 0.5);
}

/** 消除浮点尾差，保留至多 6 位小数 */
export function round6(x: number): number {
  return Math.round((x + Number.EPSILON) * 1e6) / 1e6;
}

/** 把任意克数吸附到当前刻度的整数格上 */
export function snapToGrid(grams: number, step: number): number {
  if (!Number.isFinite(grams) || !(step > 0)) return grams;
  const ticks = roundHalfUp(grams / step);
  return round6(ticks * step);
}

/** 刻度的小数位数（0.1 -> 1，0.5 -> 1，2 -> 0，0.01 -> 2），上限 3 */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const s = String(step);
  const i = s.indexOf('.');
  return i < 0 ? 0 : Math.min(3, s.length - i - 1);
}

/** 按刻度精度格式化实称克数 */
export function fmtGrid(grams: number, step: number): string {
  if (!Number.isFinite(grams)) return '—';
  return grams.toFixed(stepDecimals(step));
}

/** 格式化理论/任意克数：最多 2 位小数并去掉尾零 */
export function fmtNum(grams: number, maxDec = 2): string {
  if (!Number.isFinite(grams)) return '—';
  const rounded = Math.round(grams * 10 ** maxDec) / 10 ** maxDec;
  return String(rounded);
}

export function fmtStep(step: number): string {
  return fmtGrid(step, step);
}

export function clampPositive(v: number): number {
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/* --------------------------------- 配置校验 --------------------------------- */

export function validateConfig(config: PracticeConfig): string[] {
  const errors: string[] = [];
  const { colors, stepGrams, anchor } = config;

  if (!Array.isArray(colors) || colors.length === 0) {
    errors.push('至少需要一种色泥。');
    return errors;
  }
  colors.forEach((c, i) => {
    if (!c.name.trim()) errors.push(`第 ${i + 1} 行色泥缺少名称。`);
    if (!Number.isFinite(c.portions) || c.portions <= 0) {
      errors.push(`「${c.name || `第 ${i + 1} 色`}」的份数必须是大于 0 的数。`);
    }
    if (!Number.isFinite(c.stockGrams) || c.stockGrams < 0) {
      errors.push(`「${c.name || `第 ${i + 1} 色`}」的库存上限必须是不小于 0 的克数。`);
    }
  });

  if (!Number.isFinite(stepGrams) || stepGrams <= 0) {
    errors.push('秤的最小刻度必须是大于 0 的克数。');
  }
  if (!Number.isFinite(anchor.grams) || anchor.grams <= 0) {
    errors.push(anchor.kind === 'total' ? '目标总重必须是大于 0 的克数。' : '被固定色泥的克数必须是大于 0 的数。');
  }
  if (anchor.kind === 'color') {
    const target = colors.find((c) => c.id === anchor.colorId);
    if (!target) errors.push('固定克数的色泥已不存在，请重新选择固定项。');
  }
  return errors;
}

/** 解析固定项，得到理论目标总重与份数总和 */
export function resolveTarget(config: PracticeConfig): { targetGrams: number; portionTotal: number } {
  const P = config.colors.reduce((s, c) => s + c.portions, 0);
  if (config.anchor.kind === 'total') {
    return { targetGrams: config.anchor.grams, portionTotal: P };
  }
  const locked = config.colors.find((c) => c.id === config.anchor.colorId);
  const k = locked ?? config.colors[0];
  // 固定 k 色克数 g_k：T = g_k * P / p_k
  const targetGrams = (config.anchor.grams * P) / k.portions;
  return { targetGrams, portionTotal: P };
}

/* --------------------------------- 称量单计算 --------------------------------- */

interface RawQuota {
  color: ClayColorDef;
  order: number;
  theoryGrams: number;
  theoryTicks: number;
  floorTicks: number;
  frac: number;
  exactHalf: boolean;
}

/**
 * 生成称量单：理论值 + 落格实称值 + 逐格补差记录。
 * 调用方应先通过 validateConfig；本函数对异常输入做防御性处理。
 */
export function buildSheet(
  colors: ClayColorDef[],
  step: number,
  targetGrams: number,
  anchor: AnchorSpec,
  createdAt: number = Date.now(),
): WeighSheet {
  const P = colors.reduce((s, c) => s + c.portions, 0);
  const safeStep = step > 0 ? step : 1;

  // 1) 理论配额（格）
  const raw: RawQuota[] = colors.map((color, order) => {
    const theoryGrams = (targetGrams * color.portions) / P;
    let theoryTicks = theoryGrams / safeStep;
    // 把浮点尾差造成的「近整数」吸附为整数
    const nearest = Math.round(theoryTicks);
    if (Math.abs(theoryTicks - nearest) < FLOAT_EPS) theoryTicks = nearest;

    let floorTicks = Math.floor(theoryTicks + FLOAT_EPS);
    let frac = round6(theoryTicks - floorTicks);
    if (frac < FLOAT_EPS) {
      frac = 0;
    } else if (frac > 1 - FLOAT_EPS) {
      floorTicks += 1;
      frac = 0;
    }
    const exactHalf = Math.abs(frac - 0.5) < TIE_EPS;
    return { color, order, theoryGrams, theoryTicks, floorTicks, frac, exactHalf };
  });

  // 2) 目标格数与待补格数
  let targetTicks = roundHalfUp(targetGrams / safeStep);
  const baseSum = raw.reduce((s, r) => s + r.floorTicks, 0);
  let left = targetTicks - baseSum;
  if (left < 0) {
    // 数学上不应发生（Σfloor(t_i) ≤ floor(Σt_i) ≤ round(Σt_i)）；浮点防御
    targetTicks = baseSum;
    left = 0;
  }

  // 3) 固定顺序排序：余数降序；同余（含半格平局）按配方 order 升序
  const ranked = [...raw].sort((a, b) => {
    if (b.frac !== a.frac) return b.frac - a.frac;
    return a.order - b.order;
  });

  const assigned = new Map<string, number>(); // colorId -> 分配到的补差格序号
  const assignments: GridAssignment[] = [];

  if (left > raw.length) {
    // 防御性兜底：正常比例下 L ≤ 颜色数。多余格按固定配方顺序逐格循环补。
    let gridNo = 1;
    let guard = 0;
    while (left > 0 && guard < raw.length * 1000) {
      const pick = raw[gridNo % raw.length];
      assigned.set(pick.color.id, (assigned.get(pick.color.id) ?? 0) + 1);
      assignments.push({
        gridNo,
        colorId: pick.color.id,
        frac: pick.frac,
        exactHalf: pick.exactHalf,
        tieColorIds: [],
      });
      left -= 1;
      gridNo += 1;
      guard += 1;
    }
  } else {
    for (let g = 0; g < left; g += 1) {
      const winner = ranked[g];
      assigned.set(winner.color.id, 1);
      const tieColorIds = raw
        .filter((r) => r.color.id !== winner.color.id && Math.abs(r.frac - winner.frac) < TIE_EPS)
        .map((r) => r.color.id)
        .sort((a, b) => {
          const oa = raw.find((r) => r.color.id === a)?.order ?? 0;
          const ob = raw.find((r) => r.color.id === b)?.order ?? 0;
          return oa - ob;
        });
      assignments.push({
        gridNo: g + 1,
        colorId: winner.color.id,
        frac: winner.frac,
        exactHalf: winner.exactHalf,
        tieColorIds,
      });
    }
  }

  // 4) 组装行
  const rows: SheetRow[] = raw.map((r) => {
    const extra = assigned.get(r.color.id) ?? 0;
    const ticks = r.floorTicks + extra;
    const grams = round6(ticks * safeStep);
    return {
      colorId: r.color.id,
      order: r.order,
      portions: r.color.portions,
      theoryGrams: r.theoryGrams,
      theoryTicks: r.theoryTicks,
      floorTicks: r.floorTicks,
      frac: r.frac,
      exactHalf: r.exactHalf,
      ticks,
      grams,
      extraGrid: extra > 0,
      deltaGrams: round6(grams - r.theoryGrams),
    };
  });

  const sumGrams = round6(rows.reduce((s, r) => s + r.grams, 0));
  const alignedGrams = round6(targetTicks * safeStep);
  const offGridDeltaGrams = round6(targetGrams - alignedGrams);
  const targetOnGrid = Math.abs(targetGrams / safeStep - Math.round(targetGrams / safeStep)) < FLOAT_EPS;
  const lastGridColorId = assignments.length > 0 ? assignments[assignments.length - 1].colorId : null;

  return {
    id: uid(),
    createdAt,
    stepGrams: safeStep,
    anchor,
    targetGrams,
    portionTotal: P,
    targetTicks,
    alignedGrams,
    offGridDeltaGrams,
    targetOnGrid,
    rows,
    assignments,
    lastGridColorId,
    sumGrams,
    balanced: Math.abs(sumGrams - alignedGrams) < 1e-6,
  };
}

/** 从配置直接计算称量单；配置非法时返回 null 与错误列表 */
export function computeSheet(config: PracticeConfig): { sheet: WeighSheet | null; errors: string[] } {
  const errors = validateConfig(config);
  if (errors.length > 0) return { sheet: null, errors };
  const { targetGrams } = resolveTarget(config);
  return { sheet: buildSheet(config.colors, config.stepGrams, targetGrams, config.anchor), errors: [] };
}

/* -------------------------------- 连续加料日志 -------------------------------- */

/** 第 i 笔的实际净重（克）= 本笔累计 - 上笔累计（首笔相对去皮零点） */
export function stepNetGrams(log: LogStep[], index: number): number {
  const cur = log[index]?.cumGrams ?? 0;
  const prev = index === 0 ? 0 : log[index - 1]?.cumGrams ?? 0;
  return round6(cur - prev);
}

export function addLogStep(state: PracticeState): PracticeState {
  const firstColor = state.config.colors[0]?.id ?? 'red';
  const lastCum = state.log.length > 0 ? state.log[state.log.length - 1].cumGrams : 0;
  const step: LogStep = { id: uid(), colorId: firstColor, cumGrams: round6(lastCum) };
  return { ...state, log: [...state.log, step] };
}

export function removeLogStep(state: PracticeState, id: string): PracticeState {
  return { ...state, log: state.log.filter((s) => s.id !== id) };
}

export function moveLogStep(state: PracticeState, id: string, dir: -1 | 1): PracticeState {
  const idx = state.log.findIndex((s) => s.id === id);
  const j = idx + dir;
  if (idx < 0 || j < 0 || j >= state.log.length) return state;
  const log = [...state.log];
  [log[idx], log[j]] = [log[j], log[idx]];
  return { ...state, log };
}

export function setLogColor(state: PracticeState, id: string, colorId: string): PracticeState {
  return { ...state, log: state.log.map((s) => (s.id === id ? { ...s, colorId } : s)) };
}

/**
 * 直接修改某笔的「秤面累计读数」。
 * 累计数是秤的读数，吸附到当前刻度；相邻笔的净重由差值自动重算。
 */
export function setLogCum(state: PracticeState, id: string, gramsRaw: number): PracticeState {
  const step = state.config.stepGrams;
  const cum = snapToGrid(gramsRaw, step);
  return {
    ...state,
    log: state.log.map((s) => (s.id === id ? { ...s, cumGrams: cum } : s)),
  };
}

/**
 * 修正某笔的「实际净重」（改错一笔）：
 * 新净重吸附到刻度，算出与原净重的差值 delta，把本笔及之后所有累计读数
 * 整体平移 delta —— 后续各笔之间的净重保持不变，但受影响的累计读数全部更新。
 */
export function setLogNet(state: PracticeState, id: string, netRaw: number): PracticeState {
  const step = state.config.stepGrams;
  const net = snapToGrid(netRaw, step);
  const idx = state.log.findIndex((s) => s.id === id);
  if (idx < 0) return state;
  const prevCum = idx === 0 ? 0 : state.log[idx - 1].cumGrams;
  const oldNet = round6(state.log[idx].cumGrams - prevCum);
  const delta = round6(net - oldNet);
  if (Math.abs(delta) < 1e-9) return state;
  const log = state.log.map((s, i) =>
    i >= idx ? { ...s, cumGrams: round6(s.cumGrams + delta) } : s,
  );
  return { ...state, log };
}

/* ------------------------------- 超加放大诊断（需求 4） ------------------------------- */

export interface ColorAggregate {
  colorId: string;
  addedGrams: number;
  steps: { stepId: string; order: number; netGrams: number }[];
}

export interface ContinuationRow {
  colorId: string;
  portions: number;
  /** 锅中已实际加入的总量 */
  usedGrams: number;
  /** 最低放大目标下，称量单给出的最终实称克数 */
  finalGrams: number;
  /** 还需补加 = max(0, final - used) */
  needAddGrams: number;
  /** 库存总量上限 */
  stockGrams: number;
  /** 已用后剩余材料 */
  remainingGrams: number;
  /** final 超过库存的缺口（>0 即该色凑不成） */
  gapGrams: number;
  /** 完成补加所需但剩余不够的量 */
  finishGapGrams: number;
  feasible: boolean;
}

export interface ScaleUpAnalysis {
  /** 是否存在「某色实加超过当前称量单计划」的超加 */
  triggered: boolean;
  /** 超加明细 */
  overAdded: { colorId: string; addedGrams: number; plannedGrams: number }[];
  /** 比例反推中最吃紧（a_i / p_i 最大）的颜色 —— 决定最低放大目标 */
  bindingColorId: string | null;
  /** 连续意义上的最低目标总重 T* = P * max(a_i / p_i) */
  minTargetGrams: number;
  /** 在 T* 处生成的落格称量单（已保证各最终格量 ≥ 已加量） */
  sheet: WeighSheet | null;
  rows: ContinuationRow[];
  /** 库存上限内能否凑成 */
  feasible: boolean;
  /** 定位到的短缺项（按缺口降序） */
  shortages: ContinuationRow[];
}

export function aggregateLog(log: LogStep[], colors: ClayColorDef[]): ColorAggregate[] {
  const map = new Map<string, ColorAggregate>();
  colors.forEach((c) => map.set(c.id, { colorId: c.id, addedGrams: 0, steps: [] }));
  log.forEach((step, i) => {
    const agg = map.get(step.colorId);
    if (!agg) return;
    const net = stepNetGrams(log, i);
    agg.addedGrams = round6(agg.addedGrams + net);
    agg.steps.push({ stepId: step.id, order: i + 1, netGrams: net });
  });
  return [...map.values()];
}

export function analyzeContinuation(state: PracticeState): ScaleUpAnalysis {
  const { config, log } = state;
  const colors = config.colors;
  const P = colors.reduce((s, c) => s + c.portions, 0);
  const agg = aggregateLog(log, colors);
  const addedById = new Map(agg.map((a) => [a.colorId, a.addedGrams]));

  const current = computeSheet(config).sheet;
  const overAdded = colors
    .map((c) => {
      const added = addedById.get(c.id) ?? 0;
      const planned = current?.rows.find((r) => r.colorId === c.id)?.grams ?? 0;
      return { colorId: c.id, addedGrams: added, plannedGrams: planned };
    })
    .filter((x) => x.addedGrams > x.plannedGrams + 1e-6);

  const positive = colors
    .map((c) => ({ c, ratio: (addedById.get(c.id) ?? 0) / c.portions }))
    .filter((x) => (addedById.get(x.c.id) ?? 0) > 1e-9);

  if (positive.length === 0) {
    return {
      triggered: false,
      overAdded: [],
      bindingColorId: null,
      minTargetGrams: 0,
      sheet: null,
      rows: [],
      feasible: true,
      shortages: [],
    };
  }

  // 最低整批目标：让「相对份数加得最多」的颜色恰好达到其已加量
  let binding = positive[0];
  for (const x of positive) {
    if (x.ratio > binding.ratio + 1e-12) binding = x;
  }
  const minTargetGrams = round6((binding.ratio * P));
  const sheet = buildSheet(colors, config.stepGrams, minTargetGrams, { kind: 'total', grams: minTargetGrams });

  const rows: ContinuationRow[] = colors.map((c) => {
    const used = round6(addedById.get(c.id) ?? 0);
    const sr = sheet.rows.find((r) => r.colorId === c.id);
    const finalGrams = sr?.grams ?? 0;
    const needAddGrams = round6(Math.max(0, finalGrams - used));
    const remainingGrams = round6(Math.max(0, c.stockGrams - used));
    const gapGrams = round6(Math.max(0, finalGrams - c.stockGrams));
    const finishGapGrams = round6(Math.max(0, needAddGrams - remainingGrams));
    const feasible = gapGrams <= 1e-6 && finishGapGrams <= 1e-6;
    return {
      colorId: c.id,
      portions: c.portions,
      usedGrams: used,
      finalGrams,
      needAddGrams,
      stockGrams: c.stockGrams,
      remainingGrams,
      gapGrams,
      finishGapGrams,
      feasible,
    };
  });

  const shortages = rows.filter((r) => !r.feasible).sort((a, b) => b.gapGrams - a.gapGrams);

  return {
    triggered: overAdded.length > 0,
    overAdded,
    bindingColorId: binding.c.id,
    minTargetGrams,
    sheet,
    rows,
    feasible: shortages.length === 0,
    shortages,
  };
}

/* ----------------------------- 刻度变更对比与撤回（需求 5） ----------------------------- */

export function archiveCurrentSheet(state: PracticeState, label?: string): PracticeState {
  const { sheet } = computeSheet(state.config);
  if (!sheet) return state;
  const snapshot: SheetSnapshot = {
    id: uid(),
    at: Date.now(),
    label: label ?? `手动存档 · 刻度 ${fmtStep(state.config.stepGrams)}g`,
    sheet,
  };
  return { ...state, archive: [snapshot, ...state.archive] };
}

/**
 * 变更秤的最小刻度：把调整前/调整后两份称量单都固化进存档，
 * 并记录本次调整以便一键撤回（只恢复刻度，存档记录全部保留）。
 */
export function changeStep(state: PracticeState, nextStepRaw: number): PracticeState {
  const nextStep = snapToGrid(nextStepRaw, nextStepRaw); // 刻度本身不必吸附，仅校验正数
  if (!Number.isFinite(nextStep) || nextStep <= 0) return state;
  if (Math.abs(nextStep - state.config.stepGrams) < 1e-12) return state;

  const before = computeSheet(state.config).sheet;
  const nextConfig: PracticeConfig = { ...state.config, stepGrams: nextStep };
  const after = computeSheet(nextConfig).sheet;

  const beforeSnap: SheetSnapshot | null = before
    ? { id: uid(), at: Date.now(), label: `刻度 ${fmtStep(state.config.stepGrams)}g → ${fmtStep(nextStep)}g · 调整前`, sheet: before }
    : null;
  const afterSnap: SheetSnapshot | null = after
    ? { id: uid(), at: Date.now(), label: `刻度 ${fmtStep(state.config.stepGrams)}g → ${fmtStep(nextStep)}g · 调整后`, sheet: after }
    : null;

  const record: ScaleChangeRecord = {
    id: uid(),
    at: Date.now(),
    fromStep: state.config.stepGrams,
    toStep: nextStep,
    beforeSnapshotId: beforeSnap?.id ?? null,
    afterSnapshotId: afterSnap?.id ?? null,
    undone: false,
  };

  const archive = [...(afterSnap ? [afterSnap] : []), ...(beforeSnap ? [beforeSnap] : []), ...state.archive];
  return { ...state, config: nextConfig, archive, scaleChange: record };
}

/** 撤回最近一次刻度调整：刻度恢复为调整前；对比存档原样保留 */
export function undoScaleChange(state: PracticeState): PracticeState {
  if (!state.scaleChange || state.scaleChange.undone) return state;
  return {
    ...state,
    config: { ...state.config, stepGrams: state.scaleChange.fromStep },
    scaleChange: { ...state.scaleChange, undone: true },
  };
}

/* --------------------------------- 内置样例（需求 6） --------------------------------- */

export const DEFAULT_COLORS: ClayColorDef[] = [
  { id: 'red', name: '朱红', hex: '#d9544a', portions: 3, stockGrams: 120 },
  { id: 'yellow', name: '柠黄', hex: '#e8b93c', portions: 2, stockGrams: 120 },
  { id: 'blue', name: '湖蓝', hex: '#4a7fb8', portions: 1, stockGrams: 120 },
];

export function defaultPracticeState(): PracticeState {
  const state: PracticeState = {
    config: {
      colors: DEFAULT_COLORS.map((c) => ({ ...c })),
      stepGrams: 1,
      anchor: { kind: 'total', grams: 30 },
    },
    log: [
      { id: uid(), colorId: 'red', cumGrams: 15 },
      { id: uid(), colorId: 'yellow', cumGrams: 25 },
      { id: uid(), colorId: 'blue', cumGrams: 30 },
    ],
    archive: [],
    scaleChange: null,
    activeTab: 'recipe',
    sampleTag: null,
  };
  return state;
}

/**
 * 样例 A「半格定格」：
 * 配方 朱红 2 : 柠黄 6 : 湖蓝 4，秤刻度 1g；固定朱红 = 6.5g。
 * 推出总重 39g；朱红与柠黄的理论值都正好落在半格（6.5 / 19.5），
 * 只剩 1 个补差格，同余平局按固定顺序判给配方最前的朱红。
 */
export function makeHalfGridSample(): PracticeState {
  return {
    config: {
      colors: [
        { id: 'red', name: '朱红', hex: '#d9544a', portions: 2, stockGrams: 200 },
        { id: 'yellow', name: '柠黄', hex: '#e8b93c', portions: 6, stockGrams: 200 },
        { id: 'blue', name: '湖蓝', hex: '#4a7fb8', portions: 4, stockGrams: 200 },
      ],
      stepGrams: 1,
      anchor: { kind: 'color', colorId: 'red', grams: 6.5 },
    },
    log: [],
    archive: [],
    scaleChange: null,
    activeTab: 'recipe',
    sampleTag: 'half-grid',
  };
}

/**
 * 样例 B「加错无解」：
 * 配方 朱红 3 : 柠黄 2 : 湖蓝 1，目标 30g，刻度 1g；
 * 同一容器顺序加料：柠黄累计 10（净重 10，刚好）→ 朱红累计 28（净重 18，
 * 比计划 15 多 3g）→ 湖蓝累计 33（净重 5，刚好）。
 * 朱红把最低整批目标抬到 36g，放大单需 柠黄 12g，但柠黄库存只有 10g
 * （且 10g 已全部下锅）→ 定位差在柠黄，当前材料无解。
 */
export function makeNoSolutionSample(): PracticeState {
  return {
    config: {
      colors: [
        { id: 'red', name: '朱红', hex: '#d9544a', portions: 3, stockGrams: 50 },
        { id: 'yellow', name: '柠黄', hex: '#e8b93c', portions: 2, stockGrams: 10 },
        { id: 'blue', name: '湖蓝', hex: '#4a7fb8', portions: 1, stockGrams: 20 },
      ],
      stepGrams: 1,
      anchor: { kind: 'total', grams: 30 },
    },
    log: [
      { id: uid(), colorId: 'yellow', cumGrams: 10 },
      { id: uid(), colorId: 'red', cumGrams: 28 },
      { id: uid(), colorId: 'blue', cumGrams: 33 },
    ],
    archive: [],
    scaleChange: null,
    activeTab: 'continuous',
    sampleTag: 'no-solution',
  };
}

/* --------------------------------- 进度持久化（需求 6） --------------------------------- */

export const STORAGE_KEY = 'clay-weigh-practice-v1';

export function savePracticeState(state: PracticeState): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function loadPracticeState(): PracticeState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PracticeState;
    if (!parsed || !parsed.config || !Array.isArray(parsed.config.colors) || parsed.config.colors.length !== 3) {
      return null;
    }
    if (!Array.isArray(parsed.log) || !Array.isArray(parsed.archive)) return null;
    // 补齐可能缺失的字段，保证旧存档也能渲染
    return {
      ...defaultPracticeState(),
      ...parsed,
      config: {
        ...defaultPracticeState().config,
        ...parsed.config,
        anchor: { ...defaultPracticeState().config.anchor, ...parsed.config.anchor },
      },
    };
  } catch {
    return null;
  }
}

export function clearPracticeState(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
