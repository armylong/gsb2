/**
 * 纸带卷轮读数的纯数学逻辑。
 *
 * 约定:
 * - 距离单位为「格」(cm),1 个单位 = 个位轮转一个数字;
 * - 纸带上的位置是连续实数,允许落在两个整格之间;
 * - 每位轮的转角 angle = -360 * 数值,数字向下走表示正向拉纸带,
 *   即数值增大 1,整轮顺时针转 360°;
 * - 第 place 位(个位 0、十位 1、百位 2)在位置 v 处经过的整格数 = floor(v / 10^place)。
 */

export const EPS = 1e-6;
export const MAX_ABS = 999.9;

/** 消除浮点噪声,统一保留三位小数(0.001 格 = 细刻度的 1/10)。 */
export function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function clampPos(v: number): number {
  return Math.min(MAX_ABS, Math.max(-MAX_ABS, round3(v)));
}

export function isWhole(v: number, step = 1): boolean {
  return Math.abs(v / step - Math.round(v / step)) < EPS / step;
}

/** 数学意义上的取模(结果恒在 [0, 10))。 */
export function mod10(v: number): number {
  return ((v % 10) + 10) % 10;
}

/** 第 place 位轮当前的转角(度)。 */
export function wheelAngle(v: number, place: number): number {
  const a = -360 * (v / Math.pow(10, place));
  return Object.is(a, -0) ? 0 : a;
}

/** 第 place 位轮在读数指针处应显示的数字。 */
export function topDigit(v: number, place: number): number {
  const units = Math.floor(v / Math.pow(10, place) + EPS);
  return mod10(units);
}

export function signOf(v: number): -1 | 0 | 1 {
  if (v > EPS) return 1;
  if (v < -EPS) return -1;
  return 0;
}

/**
 * 从 from 移动到 to 时,第 place 位轮跨过的整格边界(刻度值)列表。
 * 正向移动列出被越过并落在身后的刻度;倒拉列出退回去跨过的刻度。
 */
export function crossedBoundaries(from: number, to: number, place: number): number[] {
  const step = Math.pow(10, place);
  const out: number[] = [];
  if (to > from + EPS) {
    const first = Math.floor(from / step + EPS) + 1;
    for (let b = first; b * step <= to + EPS; b++) out.push(b * step);
  } else if (to < from - EPS) {
    const first = Math.ceil(from / step - EPS) - 1;
    for (let b = first; b * step >= to - EPS; b--) out.push(b * step);
  }
  return out;
}

export interface MoveBreakdown {
  /** 每位轮各自转过的整圈数(带符号)。 */
  turns: [number, number, number];
  /** 个位跨过的刻度。 */
  ones: number[];
  /** 十位跨过的刻度。 */
  tens: number[];
  /** 百位跨过的刻度。 */
  hundreds: number[];
  /** 同时有两位及以上跨过的刻度(连着进位/借位)。 */
  chainAt: number[];
  /** 链式跨越的最高位(2 = 三位一起)。 */
  maxChainPlace: number;
}

export function analyzeMove(from: number, to: number): MoveBreakdown {
  const d = to - from;
  const turns: [number, number, number] = [
    round3(d),
    round3(d / 10),
    round3(d / 100),
  ];
  const ones = crossedBoundaries(from, to, 0);
  const tens = crossedBoundaries(from, to, 1);
  const hundreds = crossedBoundaries(from, to, 2);
  const chainAt = tens.filter((b) => ones.includes(b));
  let maxChainPlace = 0;
  for (const b of chainAt) {
    if (hundreds.includes(b)) maxChainPlace = Math.max(maxChainPlace, 2);
    else maxChainPlace = Math.max(maxChainPlace, 1);
  }
  return { turns, ones, tens, hundreds, chainAt, maxChainPlace };
}

export interface BetweenInfo {
  /** 是否停在两格之间(非整格)。 */
  between: boolean;
  /** 已经过的上一个整格刻度。 */
  passedTick: number;
  /** 距下一个整格还差多少(正数)。 */
  remain: number;
  /** 已走过该格的比例 [0,1)。 */
  fraction: number;
  /** 当前显示值的整数部分。 */
  wholePart: number;
  /** 小数部分,非负。 */
  fracPart: number;
}

/** 停在两整格之间时的刻度信息(以读数方式对应的值为准)。 */
export function betweenInfo(value: number): BetweenInfo {
  const wholePart = Math.floor(value + EPS);
  const fracPart = round3(value - wholePart);
  const between = fracPart > EPS;
  return {
    between,
    passedTick: wholePart,
    remain: round3(1 - fracPart),
    fraction: fracPart,
    wholePart,
    fracPart,
  };
}

/** 按指定步长(粗刻度 1,细刻度 0.1)给出已过刻度与剩余量。 */
export function tickProgress(value: number, step: number): { passed: number; remain: number } {
  const idx = Math.floor(value / step + EPS);
  const passed = round3(idx * step);
  return { passed, remain: round3(step - (value - passed)) };
}
