/* ============================================================
 * 辛普森悖论互动课 —— 核心数据与计算层（纯 TypeScript，无 React）
 * 所有数字均为虚构测验的「尝试人数 / 过关人数」，不含任何个人资料。
 * ============================================================ */

export type MethodId = 'A' | 'B';

export const METHODS: { id: MethodId; name: string; short: string; colorVar: string; hexLight: string; hexDark: string }[] = [
  { id: 'A', name: '做法甲', short: '甲', colorVar: '--c-a', hexLight: '#2a78d6', hexDark: '#3987e5' },
  { id: 'B', name: '做法乙', short: '乙', colorVar: '--c-b', hexLight: '#eb6834', hexDark: '#d95926' },
];

export const methodMeta = (m: MethodId) => METHODS.find((x) => x.id === m)!;

/** 小样本阈值：尝试人数低于该值给出「总数很小」提示（课堂约定，非统计定理） */
export const SMALL_N = 20;
export const MAX_GROUPS = 6;

/** 起点组固定配色槽位（颜色跟随组实体，增删组不改其他组颜色） */
export const GROUP_SLOTS = [
  { var: '--g1', light: '#1baf7a', dark: '#199e70' }, // aqua
  { var: '--g2', light: '#eda100', dark: '#c98500' }, // yellow
  { var: '--g3', light: '#e87ba4', dark: '#d55181' }, // magenta
  { var: '--g4', light: '#008300', dark: '#0ca30c' }, // green
  { var: '--g5', light: '#6250d6', dark: '#9085e9' }, // violet
  { var: '--g6', light: '#e34948', dark: '#e66767' }, // red
];

export function groupHex(slot: number, theme: 'light' | 'dark'): string {
  const s = GROUP_SLOTS[((slot - 1) % GROUP_SLOTS.length + GROUP_SLOTS.length) % GROUP_SLOTS.length];
  return theme === 'dark' ? s.dark : s.light;
}

/** 根据填充色亮度选择可读的标签文字色 */
export function labelOn(hex: string): '#ffffff' | '#141414' {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const L = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return L > 0.42 ? '#141414' : '#ffffff';
}

/* ---------------- 场景模型 ---------------- */

export interface CellRaw {
  n: string; // 尝试数（文本，便于表达空值与非法输入）
  p: string; // 过关数
}

export interface GroupState {
  id: string;
  name: string;
  colorSlot: number;
  included: boolean; // 是否纳入整体比较的分母
  A: CellRaw;
  B: CellRaw;
}

export interface LabState {
  /** 每个起点组的目标权重（0..1 分数，与 groups 顺序对齐；计算时再归一化） */
  weights: number[];
  /** 锁定的权重行：锁定后拖动其余行不会改变它 */
  locked: boolean[];
  /** 标准化队列总人数（虚构，仅用于把权重翻译成人数） */
  cohortN: string;
}

export interface Scene {
  format: 'simpson-quiz-scene';
  version: 1;
  scenarioId: string;
  precision: 0 | 1 | 2; // 百分比显示小数位
  theme: 'light' | 'dark';
  groups: GroupState[];
  lab: LabState;
}

let uidCounter = 0;
export function uid(prefix = 'g'): string {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter}_${Math.random().toString(36).slice(2, 6)}`;
}

export function emptyCell(): CellRaw {
  return { n: '', p: '' };
}

/* ---------------- 预设场景（全部为虚构数字） ---------------- */

interface PresetDef {
  id: string;
  label: string;
  short: string;
  build: () => Scene;
}

function makeScene(
  scenarioId: string,
  precision: 0 | 1 | 2,
  rows: { name: string; colorSlot: number; A: [string, string]; B: [string, string]; included?: boolean }[],
  labWeights?: number[],
  cohortN = '1000',
): Scene {
  const groups: GroupState[] = rows.map((r) => ({
    id: uid('grp'),
    name: r.name,
    colorSlot: r.colorSlot,
    included: r.included ?? true,
    A: { n: r.A[0], p: r.A[1] },
    B: { n: r.B[0], p: r.B[1] },
  }));
  return {
    format: 'simpson-quiz-scene',
    version: 1,
    scenarioId,
    precision,
    theme: 'light',
    groups,
    lab: {
      weights: labWeights ?? groups.map(() => 1 / groups.length),
      locked: groups.map(() => false),
      cohortN,
    },
  };
}

/** 练习二：辛普森反转 —— 每组乙都更高，整体乙却更低（默认开场场景） */
function buildSimpson(): Scene {
  const s = makeScene(
    'simpson',
    2,
    [
      { name: '基础起点组', colorSlot: 1, A: ['100', '40'], B: ['200', '90'] }, // 40.0% vs 45.0%
      { name: '提高起点组', colorSlot: 2, A: ['100', '60'], B: ['100', '65'] }, // 60.0% vs 65.0%
      { name: '拔尖起点组', colorSlot: 3, A: ['200', '180'], B: ['50', '47'] }, // 90.0% vs 94.0%
    ],
    // 两种做法真实配比的平均：甲 [.25,.25,.5]，乙 [4/7,2/7,1/7]
    [0.4107142857, 0.2678571429, 0.3214285714],
  );
  return s;
}

/** 练习一：普通同向 —— 各组与整体都是乙更高 */
function buildNormal(): Scene {
  return makeScene(
    'normal',
    2,
    [
      { name: '基础起点组', colorSlot: 1, A: ['100', '40'], B: ['100', '45'] },
      { name: '提高起点组', colorSlot: 2, A: ['100', '60'], B: ['100', '65'] },
      { name: '拔尖起点组', colorSlot: 3, A: ['100', '90'], B: ['100', '94'] },
    ],
    [1 / 3, 1 / 3, 1 / 3],
  );
}

/** 练习三：差距被整数四舍五入盖掉 —— 精确差 +0.30pp，整数显示都是 75% */
function buildRounding(): Scene {
  return makeScene(
    'rounding',
    0,
    [
      { name: '基础起点组', colorSlot: 1, A: ['500', '300'], B: ['500', '302'] }, // 60.0% vs 60.4%
      { name: '提高起点组', colorSlot: 2, A: ['500', '450'], B: ['500', '451'] }, // 90.0% vs 90.2%
    ],
    [0.5, 0.5],
  );
}

/** 附加：整体精确相等（独立状态），但组内方向互相抵消 */
function buildEqual(): Scene {
  return makeScene(
    'equal',
    2,
    [
      { name: '基础起点组', colorSlot: 1, A: ['100', '50'], B: ['100', '60'] }, // 50% vs 60%
      { name: '提高起点组', colorSlot: 2, A: ['100', '80'], B: ['100', '70'] }, // 80% vs 70%
    ],
    [0.5, 0.5],
  );
}

/** 附加：小样本 / 零分母 / 过关数越界 三种校验状态集中演示 */
function buildErrors(): Scene {
  return makeScene(
    'errors',
    2,
    [
      { name: '小样本组', colorSlot: 1, A: ['3', '1'], B: ['4', '3'] },
      { name: '零分母组', colorSlot: 2, A: ['0', '0'], B: ['10', '8'] },
      { name: '越界组', colorSlot: 3, A: ['10', '12'], B: ['20', '18'] },
      { name: '正常组', colorSlot: 4, A: ['50', '40'], B: ['50', '35'] },
    ],
    [0.25, 0.25, 0.25, 0.25],
  );
}

export const PRESETS: PresetDef[] = [
  { id: 'normal', label: '练习一 · 普通同向', short: '普通方向', build: buildNormal },
  { id: 'simpson', label: '练习二 · 聚合相反', short: '辛普森反转', build: buildSimpson },
  { id: 'rounding', label: '练习三 · 舍入盖差', short: '四舍五入', build: buildRounding },
  { id: 'equal', label: '附加 · 整体完全相同', short: '精确相等', build: buildEqual },
  { id: 'errors', label: '附加 · 异常与小样本', short: '数据校验', build: buildErrors },
];

export function buildPreset(id: string): Scene {
  return (PRESETS.find((p) => p.id === id) ?? PRESETS[1]).build();
}

export const DEFAULT_SCENARIO_ID = 'simpson';

/* 练习卡片的教学说明（与预设 id 对应） */
export interface ExerciseBrief {
  id: string;
  goal: string;
  steps: string[];
  observe: string;
}

export const EXERCISES: ExerciseBrief[] = [
  {
    id: 'normal',
    goal: '先建立正常直觉：每组里乙不低于甲，合并后方向也一致。',
    steps: ['查看各组过关率柱状图与整体数字', '打开「计算明细」核对整体率是各组人数加权的结果', '到权重实验室点「统一等权」，方向不应改变'],
    observe: '组内差值与整体差值同为正（乙更高），分解图里「组内效应」与「结构效应」不会互相打架。',
  },
  {
    id: 'simpson',
    goal: '复现辛普森悖论：分开看每组乙都提高，合起来整体反而下降。',
    steps: ['先读差值图：三根组内柱都在零轴右侧，「整体」柱却在左侧', '点击整体构成图中的任意彩色块，页面会带你定位到它的起点组', '进入权重实验室，点「统一等权（每组 1/3）」并排比较原始与替换权重结果'],
    observe: '原始整体差约 −12.29pp；统一权重后变成约 +4.67pp。变化的不是任何一组的过关率，而是各组的人数权重。',
  },
  {
    id: 'rounding',
    goal: '区分「四舍五入后看起来相同」与「精确相等」。',
    steps: ['场景已设为整数百分比：两个整体率都显示 75%，差值徽章提示被舍入掩盖', '把页面上方的显示精度切到 1 位、再切到 2 位', '打开整体比例的计算明细，核对精确分数 750/1000 与 753/1000'],
    observe: '精确差为 +0.30pp（乙略高），整数四舍五入后都成了 75%。这与「完全相同」场景里交叉相乘相等是两种不同状态。',
  },
];

/* ---------------- 精确分数与格式化 ---------------- */

export interface Frac {
  num: bigint;
  den: bigint; // 恒为正
}

export function fracSign(f: Frac): -1 | 0 | 1 {
  return f.num > 0n ? 1 : f.num < 0n ? -1 : 0;
}

function gcdBig(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/** 约分（分母恒正）；分子为 0 时得到 0/1 */
export function reduceFrac(f: Frac): Frac {
  const g = gcdBig(f.num, f.den);
  return g === 0n ? f : { num: f.num / g, den: f.den / g };
}

export function fracSub(a: Frac, b: Frac): Frac {
  return reduceFrac({ num: a.num * b.den - b.num * a.den, den: a.den * b.den });
}

export function fracNumber(f: Frac): number {
  return Number(f.num) / Number(f.den);
}

/** 百分比文本：rate 为 0..1 的小数；decimals 为小数位 */
export function fmtPct(rate: number | null | undefined, decimals: number): string {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return '—';
  return `${(rate * 100).toFixed(decimals)}%`;
}

/** 差值（百分点）文本，带符号；使用排版减号 */
export function fmtPp(pp: number | null | undefined, decimals = 2): string {
  if (pp === null || pp === undefined || Number.isNaN(pp)) return '—';
  const v = Math.abs(pp).toFixed(decimals);
  if (pp > 0) return `+${v} pp`;
  if (pp < 0) return `−${v} pp`;
  return `${(0).toFixed(decimals)} pp`;
}

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString('zh-CN');
}

/* ---------------- 单元格校验 ---------------- */

export type CellStatus = 'empty' | 'invalid' | 'zero' | 'oor' | 'small' | 'ok';

export interface CellMessage {
  kind: 'error' | 'note';
  text: string;
}

export interface ParsedCell {
  nRaw: string;
  pRaw: string;
  n: number | null;
  p: number | null;
  status: CellStatus;
  messages: CellMessage[];
  rate: number | null;
  frac: Frac | null;
}

function parseCount(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d+$/.test(t)) return null;
  const v = Number(t);
  return Number.isSafeInteger(v) ? v : null;
}

export function evalCell(c: CellRaw): ParsedCell {
  const nRaw = c.n ?? '';
  const pRaw = c.p ?? '';
  const n = parseCount(nRaw);
  const p = parseCount(pRaw);
  const messages: CellMessage[] = [];

  if (nRaw.trim() === '') messages.push({ kind: 'note', text: '尝试数待填写，填入后自动计算过关率' });
  else if (n === null) messages.push({ kind: 'error', text: '尝试数必须是非负整数' });
  if (pRaw.trim() === '') messages.push({ kind: 'note', text: '过关数待填写，填入后自动计算过关率' });
  else if (p === null) messages.push({ kind: 'error', text: '过关数必须是非负整数' });

  let status: CellStatus;
  const nEmpty = nRaw.trim() === '';
  const pEmpty = pRaw.trim() === '';
  if (nEmpty || pEmpty) {
    status = 'empty';
  } else if (n === null || p === null) {
    status = 'invalid';
  } else if (n === 0) {
    if (p === 0) {
      status = 'zero';
      messages.push({ kind: 'note', text: '尝试数为 0：本组没有人参加，过关率无定义，显示为「—」' });
    } else {
      status = 'oor';
      messages.push({ kind: 'error', text: `分母（尝试数）为 0，过关率无法计算` });
      messages.push({ kind: 'error', text: `过关数 ${p} 超过尝试数 0，过关人数不能多于尝试人数` });
    }
  } else if (p > n) {
    status = 'oor';
    messages.push({ kind: 'error', text: `过关数 ${p} 大于尝试数 ${n}，超出合理范围` });
  } else if (n < SMALL_N) {
    status = 'small';
    messages.push({ kind: 'note', text: `总数很小（n=${n} < ${SMALL_N}）：比例对个别增减非常敏感，结论需谨慎` });
  } else {
    status = 'ok';
  }

  const usable = status === 'ok' || status === 'small';
  const rate = usable && n !== null && p !== null ? p / n : null;
  const frac = usable && n !== null && p !== null ? { num: BigInt(p), den: BigInt(n) } : null;
  return { nRaw, pRaw, n, p, status, messages, rate, frac };
}

export const CELL_STATUS_META: Record<CellStatus, { label: string; tone: 'ok' | 'warn' | 'err' | 'muted' }> = {
  ok: { label: '正常', tone: 'ok' },
  small: { label: '总数很小', tone: 'warn' },
  zero: { label: '分母为零', tone: 'muted' },
  oor: { label: '过关数越界', tone: 'err' },
  invalid: { label: '输入无效', tone: 'err' },
  empty: { label: '未填写', tone: 'muted' },
};

/** 比例可用于画图/计算 */
export const cellUsable = (c: ParsedCell) => c.status === 'ok' || c.status === 'small';
/** 该单元格会阻断整体求和（未填 / 非法 / 越界） */
export const cellBlocking = (c: ParsedCell) => c.status === 'empty' || c.status === 'invalid' || c.status === 'oor';

/* ---------------- 完整分析 ---------------- */

export interface GroupAnalysis {
  group: GroupState;
  cells: Record<MethodId, ParsedCell>;
  rates: Record<MethodId, number | null>;
  deltaFrac: Frac | null; // 乙率 − 甲率（精确）
  deltaPp: number | null;
  deltaSign: -1 | 0 | 1 | null;
}

export interface MethodTotal {
  method: MethodId;
  status: 'ok' | 'zero' | 'blocked';
  N: number;
  P: number;
  rate: number | null;
  frac: Frac | null;
  blockers: string[]; // 阻断整体计算的组名
  weights: Record<string, number>; // gid -> n_g / N
  contrib: Record<string, number>; // gid -> p_g / N（对整体率的贡献，单位为比例）
  terms: { gid: string; name: string; n: number; p: number; w: number; rate: number | null; contribution: number }[];
  sumNExpr: string; // 如 100 + 100 + 200
  sumPExpr: string;
}

export interface DecompTerm {
  gid: string;
  name: string;
  wA: number;
  wB: number;
  wBar: number;
  rA: number;
  rB: number;
  dr: number;
  within: number; // wBar * dr（比例）
  mix: number; // (wB - wA) * (rB + rA) / 2
}

export interface Decomposition {
  terms: DecompTerm[];
  withinPp: number;
  mixPp: number;
  totalPp: number; // = 整体差值（仅含两组率都可算的纳入组）
}

export type StoryKind = 'data-error' | 'no-overall' | 'equal' | 'reversal' | 'same-direction' | 'mixed';

export interface RoundingInfo {
  precision: 0 | 1 | 2;
  aText: string;
  bText: string;
  sameDisplay: boolean;
  exactEqual: boolean;
  hiddenGap: boolean;
  deltaText: string;
}

export interface LabResult {
  weights: number[]; // 归一化权重（与 groups 对齐）
  weightPct: number[];
  cohortN: number | null;
  implied: number[];
  ratesA: (number | null)[];
  ratesB: (number | null)[];
  rateA: number | null;
  rateB: number | null;
  deltaPp: number | null;
  blockers: { gid: string; name: string; text: string }[];
  ok: boolean;
  flip: boolean; // 与原始整体差值方向相反（均非零）
  originalSign: -1 | 0 | 1 | null;
  uniformLike: boolean;
}

export interface Analysis {
  groups: GroupAnalysis[];
  totals: Record<MethodId, MethodTotal>;
  deltaFrac: Frac | null;
  deltaPp: number | null;
  deltaSign: -1 | 0 | 1 | null;
  rounding: RoundingInfo;
  story: StoryKind;
  decomp: Decomposition | null;
  lab: LabResult;
  includedCount: number;
  excludedGroups: GroupState[];
}

function buildMethodTotal(scene: Scene, method: MethodId): MethodTotal {
  const included = scene.groups.filter((g) => g.included);
  const parsed = included.map((g) => ({ g, cell: evalCell(g[method]) }));
  const blockers = parsed.filter((x) => cellBlocking(x.cell)).map((x) => x.g.name);

  let N = 0;
  let P = 0;
  const terms = parsed.map(({ g, cell }) => {
    const n = cell.n ?? 0;
    const p = cell.p ?? 0;
    N += n;
    P += p;
    return {
      gid: g.id,
      name: g.name,
      n,
      p,
      w: 0,
      rate: cell.rate,
      contribution: 0,
      _n: n,
    };
  });

  const status: MethodTotal['status'] = blockers.length > 0 ? 'blocked' : N === 0 ? 'zero' : 'ok';
  const weights: Record<string, number> = {};
  const contrib: Record<string, number> = {};
  for (const t of terms) {
    t.w = N > 0 ? t._n / N : 0;
    t.contribution = N > 0 ? t.p / N : 0;
    weights[t.gid] = t.w;
    contrib[t.gid] = t.contribution;
  }

  const rate = status === 'ok' ? P / N : null;
  const frac: Frac | null = status === 'ok' ? { num: BigInt(P), den: BigInt(N) } : null;

  return {
    method,
    status,
    N,
    P,
    rate,
    frac,
    blockers,
    weights,
    contrib,
    terms: terms.map(({ _n, ...rest }) => rest),
    sumNExpr: terms.map((t) => String(t._n)).join(' + ') || '（无纳入组）',
    sumPExpr: terms.map((t) => String(t.p)).join(' + ') || '（无纳入组）',
  };
}

function niceWeights(lab: LabState, count: number): number[] {
  const raw = lab.weights.slice(0, count);
  while (raw.length < count) raw.push(1 / count);
  const sum = raw.reduce((a, b) => a + (Number.isFinite(b) && b > 0 ? b : 0), 0);
  if (sum <= 0) return Array(count).fill(1 / count);
  return raw.map((w) => (Number.isFinite(w) && w > 0 ? w / sum : 0));
}

function computeLab(scene: Scene, analysisDeltaSign: -1 | 0 | 1 | null): LabResult {
  const { groups, lab } = scene;
  const weights = niceWeights(lab, groups.length);
  const weightPct = weights.map((w) => w * 100);
  const cohortN = (() => {
    const t = lab.cohortN.trim();
    if (!/^\d+$/.test(t)) return null;
    const v = Number(t);
    return Number.isSafeInteger(v) ? v : null;
  })();
  const implied = weights.map((w) => (cohortN === null ? 0 : Math.round(w * cohortN)));

  const ratesA = groups.map((g) => evalCell(g.A).rate);
  const ratesB = groups.map((g) => evalCell(g.B).rate);
  const blockers: LabResult['blockers'] = [];
  groups.forEach((g, i) => {
    if (weights[i] <= 1e-9) return;
    const ca = evalCell(g.A);
    const cb = evalCell(g.B);
    if (ratesA[i] === null) blockers.push({ gid: g.id, name: g.name, text: `做法甲：${ca.messages.map((m) => m.text).join('；') || '过关率不可算'}` });
    if (ratesB[i] === null) blockers.push({ gid: g.id, name: g.name, text: `做法乙：${cb.messages.map((m) => m.text).join('；') || '过关率不可算'}` });
  });

  let rateA: number | null = null;
  let rateB: number | null = null;
  let deltaPp: number | null = null;
  if (blockers.length === 0) {
    rateA = weights.reduce((s, w, i) => s + w * (ratesA[i] ?? 0), 0);
    rateB = weights.reduce((s, w, i) => s + w * (ratesB[i] ?? 0), 0);
    deltaPp = (rateB - rateA) * 100;
  }
  const labSign: -1 | 0 | 1 | null = deltaPp === null ? null : Math.abs(deltaPp) < 1e-9 ? 0 : deltaPp > 0 ? 1 : -1;
  const flip =
    labSign !== null && analysisDeltaSign !== null && analysisDeltaSign !== 0 && labSign !== 0 && labSign !== analysisDeltaSign;
  const uniformLike = weights.every((w) => Math.abs(w - 1 / groups.length) < 1e-6);

  return { weights, weightPct, cohortN, implied, ratesA, ratesB, rateA, rateB, deltaPp, blockers, ok: blockers.length === 0, flip, originalSign: analysisDeltaSign, uniformLike };
}

function computeDecomposition(scene: Scene, ga: GroupAnalysis[]): Decomposition | null {
  const included = ga.filter((x) => x.group.included);
  const usable = included.filter((x) => x.rates.A !== null && x.rates.B !== null);
  if (usable.length === 0) return null;
  const totals = { A: buildMethodTotal(scene, 'A'), B: buildMethodTotal(scene, 'B') };
  if (totals.A.status !== 'ok' || totals.B.status !== 'ok') return null;

  const terms: DecompTerm[] = usable.map((x) => {
    const gid = x.group.id;
    const wA = totals.A.weights[gid] ?? 0;
    const wB = totals.B.weights[gid] ?? 0;
    const rA = x.rates.A as number;
    const rB = x.rates.B as number;
    const dr = rB - rA;
    const wBar = (wA + wB) / 2;
    return {
      gid,
      name: x.group.name,
      wA,
      wB,
      wBar,
      rA,
      rB,
      dr,
      within: wBar * dr,
      mix: (wB - wA) * ((rB + rA) / 2),
    };
  });
  const withinPp = terms.reduce((s, t) => s + t.within, 0) * 100;
  const mixPp = terms.reduce((s, t) => s + t.mix, 0) * 100;
  return { terms, withinPp, mixPp, totalPp: withinPp + mixPp };
}

export function computeScene(scene: Scene): Analysis {
  const groups: GroupAnalysis[] = scene.groups.map((g) => {
    const cells: Record<MethodId, ParsedCell> = { A: evalCell(g.A), B: evalCell(g.B) };
    const rates = { A: cells.A.rate, B: cells.B.rate };
    let deltaFrac: Frac | null = null;
    if (cells.A.frac && cells.B.frac) deltaFrac = fracSub(cells.B.frac, cells.A.frac);
    const deltaSign = deltaFrac ? fracSign(deltaFrac) : null;
    return {
      group: g,
      cells,
      rates,
      deltaFrac,
      deltaPp: deltaFrac ? fracNumber(deltaFrac) * 100 : null,
      deltaSign,
    };
  });

  const totals: Record<MethodId, MethodTotal> = {
    A: buildMethodTotal(scene, 'A'),
    B: buildMethodTotal(scene, 'B'),
  };

  let deltaFrac: Frac | null = null;
  if (totals.A.frac && totals.B.frac) deltaFrac = fracSub(totals.B.frac, totals.A.frac);
  const deltaSign = deltaFrac ? fracSign(deltaFrac) : null;
  const deltaPp = deltaFrac ? fracNumber(deltaFrac) * 100 : null;

  const p = scene.precision;
  const rounding: RoundingInfo = {
    precision: p,
    aText: fmtPct(totals.A.rate, p),
    bText: fmtPct(totals.B.rate, p),
    sameDisplay: totals.A.status === 'ok' && totals.B.status === 'ok' && fmtPct(totals.A.rate, p) === fmtPct(totals.B.rate, p),
    exactEqual: deltaSign === 0,
    hiddenGap: deltaSign !== null && deltaSign !== 0 && fmtPct(totals.A.rate, p) === fmtPct(totals.B.rate, p),
    deltaText: fmtPp(deltaPp, Math.max(2, p + 1)),
  };

  const decomp = computeDecomposition(scene, groups);

  // 方向判定（说明面板与图表共用同一结论，保证重开后一致）
  let story: StoryKind;
  const anyBlocker = totals.A.status === 'blocked' || totals.B.status === 'blocked';
  const bothZero = totals.A.status === 'zero' && totals.B.status === 'zero';
  if (anyBlocker) story = 'data-error';
  else if (bothZero) story = 'no-overall';
  else if (deltaSign === 0) story = 'equal';
  else if (decomp) {
    const withinSign = Math.abs(decomp.withinPp) < 1e-9 ? 0 : decomp.withinPp > 0 ? 1 : -1;
    const groupSigns = groups
      .filter((x) => x.group.included && x.deltaSign !== null)
      .map((x) => x.deltaSign as -1 | 0 | 1);
    const allGroupsSame = groupSigns.length > 0 && groupSigns.every((s) => s === groupSigns[0]) && groupSigns[0] !== 0;
    if (withinSign !== 0 && deltaSign !== withinSign) story = 'reversal';
    else if (allGroupsSame && groupSigns[0] === deltaSign) story = 'same-direction';
    else if (withinSign !== 0 && deltaSign === withinSign) story = 'same-direction';
    else story = 'mixed';
  } else {
    story = 'mixed';
  }

  const lab = computeLab(scene, deltaSign);
  return {
    groups,
    totals,
    deltaFrac,
    deltaPp,
    deltaSign,
    rounding,
    story,
    decomp,
    lab,
    includedCount: scene.groups.filter((g) => g.included).length,
    excludedGroups: scene.groups.filter((g) => !g.included),
  };
}

/* ---------------- 权重编辑器的配比重分配 ---------------- */

/**
 * 拖动第 changed 行到 newValPct（绝对百分比 0..100）：
 * 锁定行保持不变；其余未锁定行按当前比例分配剩余份额（全为 0 时均分）。
 */
export function redistributeWeights(
  weightsFrac: number[],
  locked: boolean[],
  changedIndex: number,
  newValPct: number,
): number[] {
  const pct = weightsFrac.map((w) => w * 100);
  const lockedSum = pct.reduce((s, w, i) => s + (locked[i] ? w : 0), 0);
  const freePool = Math.max(0, 100 - lockedSum);
  const v = Math.min(Math.max(newValPct, 0), freePool);
  pct[changedIndex] = v;

  const others = pct.map((_, i) => i).filter((i) => !locked[i] && i !== changedIndex);
  const remain = Math.max(0, freePool - v);
  const curSum = others.reduce((s, i) => s + pct[i], 0);
  if (others.length > 0) {
    if (curSum > 1e-9) {
      for (const i of others) pct[i] = (pct[i] / curSum) * remain;
    } else {
      const each = remain / others.length;
      for (const i of others) pct[i] = each;
    }
  }
  // 修正浮点误差到最大的未锁定行
  const drift = 100 - pct.reduce((s, w) => s + w, 0);
  if (Math.abs(drift) > 1e-9) {
    const target = others.length ? others.reduce((a, b) => (pct[a] >= pct[b] ? a : b), others[0]) : changedIndex;
    pct[target] += drift;
  }
  return pct.map((p) => p / 100);
}

/** 按给定方案权重，在「锁定行不动」的前提下把剩余份额分给未锁定行 */
export function applySchemeWeights(scene: Scene, schemeFrac: number[]): LabState {
  const { locked, cohortN } = scene.lab;
  const n = scene.groups.length;
  const cur = niceWeights(scene.lab, n);
  const lockedPct = cur.map((w, i) => (locked[i] ? w * 100 : 0));
  const lockedSum = lockedPct.reduce((a, b) => a + b, 0);
  const freePool = Math.max(0, 100 - lockedSum);
  const target = schemeFrac.slice(0, n);
  while (target.length < n) target.push(1 / n);
  const unlockedIdx = target.map((_, i) => i).filter((i) => !locked[i]);
  const schemeSumUnlocked = unlockedIdx.reduce((s, i) => s + Math.max(0, target[i]), 0);
  const next = cur.slice();
  for (let i = 0; i < n; i++) {
    if (locked[i]) next[i] = cur[i];
    else if (schemeSumUnlocked > 1e-12) next[i] = (Math.max(0, target[i]) / schemeSumUnlocked) * (freePool / 100);
    else next[i] = unlockedIdx.length ? freePool / 100 / unlockedIdx.length : 0;
  }
  return { weights: next, locked: locked.slice(), cohortN };
}

/** 某做法的真实组配比（按尝试数），不可算时回退等权 */
export function actualMixWeights(scene: Scene, method: MethodId): number[] {
  const ns = scene.groups.map((g) => evalCell(g[method]).n ?? 0);
  const sum = ns.reduce((a, b) => a + b, 0);
  if (sum <= 0) return scene.groups.map(() => 1 / scene.groups.length);
  return ns.map((n) => n / sum);
}

/** 两种做法真实配比的平均 */
export function averageMixWeights(scene: Scene): number[] {
  const a = actualMixWeights(scene, 'A');
  const b = actualMixWeights(scene, 'B');
  return a.map((w, i) => (w + b[i]) / 2);
}

/** 增删组后对齐 lab 数组：新组先给 0 权重，再整体归一（锁定保持） */
export function reconcileLab(lab: LabState, groupCount: number): LabState {
  const weights = lab.weights.slice(0, groupCount);
  const locked = lab.locked.slice(0, groupCount);
  while (weights.length < groupCount) weights.push(0);
  while (locked.length < groupCount) locked.push(false);
  return { ...lab, weights, locked };
}

/** 新增起点组（默认不纳入整体，避免空数据阻断；颜色取最小空闲槽位） */
export function addGroup(scene: Scene): Scene {
  if (scene.groups.length >= MAX_GROUPS) return scene;
  const used = new Set(scene.groups.map((g) => g.colorSlot));
  let slot = 1;
  while (used.has(slot) && slot <= GROUP_SLOTS.length) slot += 1;
  const g: GroupState = {
    id: uid('grp'),
    name: `起点组 ${scene.groups.length + 1}`,
    colorSlot: slot,
    included: false,
    A: emptyCell(),
    B: emptyCell(),
  };
  const groups = [...scene.groups, g];
  const lab = reconcileLab(scene.lab, groups.length);
  // 新组给一个小份额并重归一，避免权重全压在旧组
  lab.weights[groups.length - 1] = 1 / groups.length;
  const sum = lab.weights.reduce((a, b) => a + Math.max(0, b), 0);
  lab.weights = lab.weights.map((w) => (sum > 0 ? Math.max(0, w) / sum : 1 / groups.length));
  return { ...scene, scenarioId: 'custom', groups, lab };
}

export function removeGroup(scene: Scene, id: string): Scene {
  const idx = scene.groups.findIndex((g) => g.id === id);
  if (idx < 0) return scene;
  const groups = scene.groups.filter((g) => g.id !== id);
  const lab = reconcileLab(scene.lab, groups.length);
  // 删除位置后权重数组按剩余顺序保留，重新归一
  const sum = lab.weights.reduce((a, b) => a + Math.max(0, b), 0);
  lab.weights = lab.weights.map((w) => (sum > 0 ? Math.max(0, w) / sum : 1 / Math.max(1, groups.length)));
  return { ...scene, scenarioId: 'custom', groups, lab };
}

/* ---------------- 计算明细（点击任意比例查看） ---------------- */

export interface TraceStep {
  label: string;
  expr: string;
  result?: string;
  tone?: 'ok' | 'warn' | 'err' | 'muted';
}

export interface Trace {
  title: string;
  subtitle?: string;
  steps: TraceStep[];
  footer?: string;
}

export function cellTrace(g: GroupState, method: MethodId, cell: ParsedCell): Trace {
  const meta = methodMeta(method);
  const steps: TraceStep[] = [];
  steps.push({ label: '尝试人数（分母）', expr: `n = ${cell.nRaw.trim() === '' ? '（未填）' : cell.nRaw}`, tone: cell.n === null && cell.nRaw.trim() !== '' ? 'err' : 'muted' });
  steps.push({ label: '过关人数（分子）', expr: `p = ${cell.pRaw.trim() === '' ? '（未填）' : cell.pRaw}`, tone: cell.p === null && cell.pRaw.trim() !== '' ? 'err' : 'muted' });
  if (cell.rate !== null && cell.frac) {
    steps.push({
      label: '过关率公式',
      expr: `过关率 = 过关人数 ÷ 尝试人数 = ${cell.p} ÷ ${cell.n}`,
      result: `${fmtPct(cell.rate, 2)}（精确分数 ${cell.p}/${cell.n}）`,
      tone: 'ok',
    });
    steps.push({ label: '小数形式', expr: `${cell.p} ÷ ${cell.n}`, result: fracNumber(cell.frac).toFixed(4), tone: 'muted' });
  } else {
    const errMsg = cell.messages.filter((m) => m.kind === 'error').map((m) => m.text).join('；');
    steps.push({ label: '过关率', expr: '分子或分母无效 / 分母为 0', result: '不可计算（显示 —）', tone: 'err' });
    if (errMsg) steps.push({ label: '问题', expr: errMsg, tone: 'err' });
  }
  cell.messages.filter((m) => m.kind === 'note').forEach((m) => steps.push({ label: '提示', expr: m.text, tone: 'warn' }));
  return {
    title: `${meta.name} · ${g.name} 的过关率`,
    subtitle: '每个比例都由表里的两个计数相除得到',
    steps,
  };
}

export function totalTrace(analysis: Analysis, method: MethodId): Trace {
  const t = analysis.totals[method];
  const meta = methodMeta(method);
  const steps: TraceStep[] = [];
  const includedNames = analysis.groups.filter((x) => x.group.included).map((x) => x.group.name);
  steps.push({ label: '纳入整体的起点组', expr: includedNames.join('、') || '（无）', tone: 'muted' });
  steps.push({ label: '过关人数合计（分子）', expr: `P = ${t.sumPExpr}`, result: `P = ${fmtInt(t.P)}`, tone: t.status === 'blocked' ? 'err' : 'muted' });
  steps.push({ label: '尝试人数合计（分母）', expr: `N = ${t.sumNExpr}`, result: `N = ${fmtInt(t.N)}`, tone: t.status === 'blocked' ? 'err' : 'muted' });
  if (t.status === 'ok' && t.frac) {
    steps.push({
      label: '整体过关率',
      expr: `R = P ÷ N = ${t.P} ÷ ${t.N}`,
      result: `${fmtPct(t.rate, 2)}（精确 ${t.P}/${t.N}）`,
      tone: 'ok',
    });
    t.terms.forEach((tm) => {
      steps.push({
        label: `贡献块 · ${tm.name}`,
        expr: `${tm.p} 过关 ÷ 总尝试 ${t.N} = 权重 ${(tm.w * 100).toFixed(1)}% × 组率 ${fmtPct(tm.rate, 1)}`,
        result: `对整体率贡献 ${(tm.contribution * 100).toFixed(2)} pp`,
        tone: 'muted',
      });
    });
  } else if (t.status === 'zero') {
    steps.push({ label: '整体过关率', expr: '纳入组的尝试总数为 0', result: '不可计算（—）', tone: 'warn' });
  } else {
    steps.push({ label: '整体过关率', expr: `以下组的数据阻断了求和：${t.blockers.join('、')}`, result: '请先修正表中红色标记', tone: 'err' });
  }
  return { title: `${meta.name} · 整体过关率的计算明细`, subtitle: '整体率不是各组率的简单平均，而是按各组尝试人数加权', steps };
}

export function deltaTrace(analysis: Analysis): Trace {
  const steps: TraceStep[] = [];
  const a = analysis.totals.A;
  const b = analysis.totals.B;
  if (analysis.deltaFrac) {
    const f = analysis.deltaFrac;
    const sign = analysis.deltaSign ?? 0;
    steps.push({ label: '差值定义', expr: 'Δ = 做法乙整体率 − 做法甲整体率', tone: 'muted' });
    if (a.frac && b.frac) {
      steps.push({ label: '代入精确分数', expr: `Δ = ${b.P}/${b.N} − ${a.P}/${a.N} = (${b.P}×${a.N} − ${a.P}×${b.N}) / (${b.N}×${a.N})`, result: `= ${f.num} / ${f.den}`, tone: 'muted' });
    }
    steps.push({ label: '差值结果', expr: '换算为百分点', result: `${fmtPp(analysis.deltaPp, 2)}（${sign === 0 ? '精确为 0' : sign > 0 ? '乙更高' : '甲更高'}）`, tone: sign === 0 ? 'warn' : 'ok' });
  } else {
    steps.push({ label: '差值', expr: '两种做法的整体率尚不能同时计算', result: '—', tone: 'err' });
  }
  analysis.groups.filter((x) => x.group.included && x.deltaPp !== null).forEach((g) => {
    steps.push({ label: `组内差值 · ${g.group.name}`, expr: `乙 ${fmtPct(g.rates.B, 2)} − 甲 ${fmtPct(g.rates.A, 2)}`, result: fmtPp(g.deltaPp, 2), tone: 'muted' });
  });
  return { title: '整体差异（乙 − 甲）计算明细', subtitle: '注意：组内差值与整体差值可能方向相反', steps };
}

export function labTrace(scene: Scene, lab: LabResult): Trace {
  const steps: TraceStep[] = [];
  steps.push({ label: '替换权重', expr: scene.groups.map((g, i) => `${g.name} ${(lab.weightPct[i] ?? 0).toFixed(1)}%`).join('；'), tone: 'muted' });
  if (lab.cohortN !== null) {
    steps.push({ label: '虚构标准队列', expr: `总人数 N* = ${fmtInt(lab.cohortN)}`, result: `各组约 ${lab.implied.map((x) => fmtInt(x)).join(' / ')} 人`, tone: 'muted' });
  }
  if (lab.ok && lab.rateA !== null && lab.rateB !== null) {
    steps.push({
      label: '加权整体率（甲）',
      expr: `R*_甲 = Σ w₉·r_甲₉ = ${scene.groups.map((_g, i) => `${(lab.weights[i] * (lab.ratesA[i] ?? 0) * 100).toFixed(2)}`).join(' + ')} pp`,
      result: `${fmtPct(lab.rateA, 2)}`,
      tone: 'ok',
    });
    steps.push({
      label: '加权整体率（乙）',
      expr: `R*_乙 = Σ w₉·r_乙₉ = ${scene.groups.map((_g, i) => `${(lab.weights[i] * (lab.ratesB[i] ?? 0) * 100).toFixed(2)}`).join(' + ')} pp`,
      result: `${fmtPct(lab.rateB, 2)}`,
      tone: 'ok',
    });
    steps.push({ label: '替换权重后的差值', expr: 'Δ* = R*_乙 − R*_甲', result: fmtPp(lab.deltaPp, 2), tone: 'ok' });
  } else {
    lab.blockers.forEach((b) => steps.push({ label: `权重不可算 · ${b.name}`, expr: b.text, tone: 'err' }));
  }
  return { title: '替换权重后的计算明细', subtitle: '各组过关率保持原计数不变，只替换各组的人数权重', steps };
}

/* ---------------- 导出 / 导入 / 本地持久化 / 分享链接 ---------------- */

const STORAGE_KEY = 'simpson-quiz-lesson-scene-v1';
export const EXPORT_FORMAT = 'simpson-quiz-scene';

export function serializeScene(scene: Scene): string {
  return JSON.stringify(scene, null, 2);
}

function analysisToJson(a: Analysis) {
  return {
    generatedAt: new Date().toISOString(),
    note: '以下计算明细由页面同一套计算函数生成；重新导入场景后会按原始计数重新计算，图文说明保持一致。',
    displayPrecision: a.rounding.precision,
    overall: {
      A: {
        status: a.totals.A.status,
        attemptsN: a.totals.A.N,
        passesP: a.totals.A.P,
        rate: a.totals.A.rate === null ? null : Number((a.totals.A.rate * 100).toFixed(4)) / 100,
        exactFraction: a.totals.A.frac ? `${a.totals.A.frac.num}/${a.totals.A.frac.den}` : null,
        denominatorExpression: `${a.totals.A.sumPExpr} / ${a.totals.A.sumNExpr}`,
        blockers: a.totals.A.blockers,
        groupWeights: Object.fromEntries(
          a.groups.map((g) => [g.group.name, { weight: Number(((a.totals.A.weights[g.group.id] ?? 0) * 100).toFixed(2)), contributionPp: Number(((a.totals.A.contrib[g.group.id] ?? 0) * 100).toFixed(2)) }]),
        ),
      },
      B: {
        status: a.totals.B.status,
        attemptsN: a.totals.B.N,
        passesP: a.totals.B.P,
        rate: a.totals.B.rate === null ? null : Number((a.totals.B.rate * 100).toFixed(4)) / 100,
        exactFraction: a.totals.B.frac ? `${a.totals.B.frac.num}/${a.totals.B.frac.den}` : null,
        denominatorExpression: `${a.totals.B.sumPExpr} / ${a.totals.B.sumNExpr}`,
        blockers: a.totals.B.blockers,
        groupWeights: Object.fromEntries(
          a.groups.map((g) => [g.group.name, { weight: Number(((a.totals.B.weights[g.group.id] ?? 0) * 100).toFixed(2)), contributionPp: Number(((a.totals.B.contrib[g.group.id] ?? 0) * 100).toFixed(2)) }]),
        ),
      },
      differenceBEminusA_pp: a.deltaPp === null ? null : Number(a.deltaPp.toFixed(4)),
      exactDifference: a.deltaFrac ? `${a.deltaFrac.num}/${a.deltaFrac.den}` : null,
      directionState: a.story,
      rounding: {
        precision: a.rounding.precision,
        displayedA: a.rounding.aText,
        displayedB: a.rounding.bText,
        hiddenGap: a.rounding.hiddenGap,
        exactEqual: a.rounding.exactEqual,
      },
      decomposition_pp: a.decomp ? { withinGroupEffect: Number(a.decomp.withinPp.toFixed(4)), weightMixEffect: Number(a.decomp.mixPp.toFixed(4)), total: Number(a.decomp.totalPp.toFixed(4)) } : null,
    },
    groups: a.groups.map((g) => ({
      name: g.group.name,
      includedInOverall: g.group.included,
      A: { attempts: g.cells.A.n, passes: g.cells.A.p, status: g.cells.A.status, passRate: g.rates.A === null ? null : Number((g.rates.A * 100).toFixed(4)) / 100, exactFraction: g.cells.A.frac ? `${g.cells.A.frac.num}/${g.cells.A.frac.den}` : null, messages: g.cells.A.messages.map((m) => m.text) },
      B: { attempts: g.cells.B.n, passes: g.cells.B.p, status: g.cells.B.status, passRate: g.rates.B === null ? null : Number((g.rates.B * 100).toFixed(4)) / 100, exactFraction: g.cells.B.frac ? `${g.cells.B.frac.num}/${g.cells.B.frac.den}` : null, messages: g.cells.B.messages.map((m) => m.text) },
      groupDifferenceBEminusA_pp: g.deltaPp === null ? null : Number(g.deltaPp.toFixed(4)),
    })),
    reweighted: {
      weightsPercent: a.lab.weightPct.map((w) => Number(w.toFixed(2))),
      cohortSizeN: a.lab.cohortN,
      impliedHeadcounts: a.lab.implied,
      rateA: a.lab.rateA === null ? null : Number((a.lab.rateA * 100).toFixed(4)) / 100,
      rateB: a.lab.rateB === null ? null : Number((a.lab.rateB * 100).toFixed(4)) / 100,
      difference_pp: a.lab.deltaPp === null ? null : Number(a.lab.deltaPp.toFixed(4)),
      flippedAcrossZero: a.lab.flip,
      blockers: a.lab.blockers,
    },
    excludedGroups: a.excludedGroups.map((g) => g.name),
  };
}

export function buildExportEnvelope(scene: Scene, analysis: Analysis) {
  return {
    format: EXPORT_FORMAT,
    app: 'simpson-quiz-lesson',
    exportedAt: new Date().toISOString(),
    scene: JSON.parse(serializeScene(scene)) as Scene,
    calculations: analysisToJson(analysis),
  };
}

export function downloadJson(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** 宽容地解析导入的 JSON：支持完整导出包或纯场景 */
export function parseSceneJson(text: string): Scene {
  const obj = JSON.parse(text) as Record<string, unknown>;
  const rawScene = (obj && typeof obj === 'object' && 'scene' in obj ? (obj as { scene: unknown }).scene : obj) as Partial<Scene>;
  if (!rawScene || !Array.isArray(rawScene.groups) || rawScene.groups.length === 0) {
    throw new Error('文件里没有找到起点组数据（groups）');
  }
  if (rawScene.groups.length > MAX_GROUPS) throw new Error(`最多 ${MAX_GROUPS} 个起点组`);
  const groups: GroupState[] = rawScene.groups.map((g, i) => {
    const gg = g as Partial<GroupState>;
    const cell = (c: unknown): CellRaw => {
      const cc = (c ?? {}) as Partial<CellRaw>;
      return { n: typeof cc.n === 'string' ? cc.n : cc.n === null || cc.n === undefined ? '' : String(cc.n), p: typeof cc.p === 'string' ? cc.p : cc.p === null || cc.p === undefined ? '' : String(cc.p) };
    };
    return {
      id: typeof gg.id === 'string' && gg.id ? gg.id : uid('imp'),
      name: typeof gg.name === 'string' && gg.name.trim() ? gg.name : `起点组 ${i + 1}`,
      colorSlot: typeof gg.colorSlot === 'number' ? ((gg.colorSlot - 1) % GROUP_SLOTS.length) + 1 : ((i % GROUP_SLOTS.length) + 1),
      included: gg.included !== false,
      A: cell(gg.A),
      B: cell(gg.B),
    };
  });
  const labRaw = (rawScene.lab ?? {}) as Partial<LabState>;
  const lab = reconcileLab(
    {
      weights: Array.isArray(labRaw.weights) ? labRaw.weights.map((w) => (typeof w === 'number' && Number.isFinite(w) ? w : 1 / groups.length)) : groups.map(() => 1 / groups.length),
      locked: Array.isArray(labRaw.locked) ? labRaw.locked.map(Boolean) : groups.map(() => false),
      cohortN: typeof labRaw.cohortN === 'string' ? labRaw.cohortN : typeof labRaw.cohortN === 'number' ? String(labRaw.cohortN) : '1000',
    },
    groups.length,
  );
  const precision = rawScene.precision === 0 || rawScene.precision === 1 || rawScene.precision === 2 ? rawScene.precision : 2;
  const theme = rawScene.theme === 'dark' ? 'dark' : 'light';
  return {
    format: EXPORT_FORMAT,
    version: 1,
    scenarioId: typeof rawScene.scenarioId === 'string' ? rawScene.scenarioId : 'custom',
    precision,
    theme,
    groups,
    lab,
  };
}

export function saveSceneLocal(scene: Scene): void {
  try {
    localStorage.setItem(STORAGE_KEY, serializeScene(scene));
  } catch {
    /* 隐私模式等情况下静默失败 */
  }
}

export function loadSceneLocal(): Scene | null {
  try {
    const t = localStorage.getItem(STORAGE_KEY);
    return t ? parseSceneJson(t) : null;
  } catch {
    return null;
  }
}

/* 分享链接：#scene=<unicode-safe base64 的场景 JSON> */
export function encodeSceneHash(scene: Scene): string {
  const json = serializeScene(scene);
  const b64 = btoa(unescape(encodeURIComponent(json)));
  return `#scene=${b64}`;
}

export function readSceneHash(): Scene | null {
  try {
    const m = window.location.hash.match(/scene=([A-Za-z0-9+/=%-]+)/);
    if (!m) return null;
    const b64 = decodeURIComponent(m[1]);
    const json = decodeURIComponent(escape(atob(b64)));
    return parseSceneJson(json);
  } catch {
    return null;
  }
}
