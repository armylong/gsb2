// 竖式减法的“微步骤”生成与回放。
// 整个演算过程被预先拆成一串确定的步骤，前进/后退只是移动游标，
// 任意时刻的竖式状态都由前 N 步唯一决定，保证回退再前进时完全一致。
import { Base, BASE_NAMES, toDigitChar } from './base';

export type StepKind =
  | 'check' // 看某一列：比较上下数字
  | 'no-borrow' // 够减，不用借位
  | 'borrow-source' // 从左边某列借出 1（该列减 1）
  | 'borrow-pass' // 中间的 0 列转借：0 变成 base-1
  | 'borrow-receive' // 需要借位的列收到 1，值 +base
  | 'compute'; // 算出这一列的答案数字

export interface Step {
  kind: StepKind;
  col: number; // 列下标，0 = 最左
  forCol?: number; // 借位三步：最终是为了哪一列
  from?: number; // 借位前该列的值
  to?: number; // 借位后该列的值
  topVal?: number; // check / compute 时上面的有效值
  botVal?: number; // check / compute 时下面的值
  value?: number; // compute 算出的答案数字
}

/**
 * 生成完整步骤序列。要求 top >= bot（调用方负责交换）。
 * top / bot 等长，下标 0 为最左。
 */
export function buildSteps(base: Base, top0: number[], bot: number[]): Step[] {
  const top = [...top0];
  const steps: Step[] = [];
  const n = top.length;
  for (let i = n - 1; i >= 0; i--) {
    steps.push({ kind: 'check', col: i, topVal: top[i], botVal: bot[i] });
    if (top[i] >= bot[i]) {
      steps.push({ kind: 'no-borrow', col: i, topVal: top[i], botVal: bot[i] });
    } else {
      // 往左找最近的不是 0 的列（top >= bot 保证一定找得到）
      let j = i - 1;
      while (j >= 0 && top[j] === 0) j--;
      steps.push({ kind: 'borrow-source', col: j, from: top[j], to: top[j] - 1, forCol: i });
      top[j]--;
      // 中间夹着的 0 逐列转借：0 -> base-1
      for (let k = j + 1; k < i; k++) {
        steps.push({ kind: 'borrow-pass', col: k, from: 0, to: base - 1, forCol: i });
        top[k] = base - 1;
      }
      steps.push({ kind: 'borrow-receive', col: i, from: top[i], to: top[i] + base, forCol: i });
      top[i] += base;
    }
    steps.push({ kind: 'compute', col: i, topVal: top[i], botVal: bot[i], value: top[i] - bot[i] });
  }
  return steps;
}

export interface View {
  topNow: number[]; // 各列当前有效值（借位后可能 >= base）
  changed: boolean[]; // 该列是否被借位改动过
  answer: (number | null)[]; // 已填好的答案数字
}

/** 回放前 upto 步，得到当时的竖式状态 */
export function applySteps(len: number, topInit: number[], steps: Step[], upto: number): View {
  const topNow = [...topInit];
  const changed = Array<boolean>(len).fill(false);
  const answer: (number | null)[] = Array(len).fill(null);
  for (let i = 0; i < upto && i < steps.length; i++) {
    const s = steps[i];
    if (s.kind === 'borrow-source' || s.kind === 'borrow-pass' || s.kind === 'borrow-receive') {
      topNow[s.col] = s.to!;
      changed[s.col] = true;
    } else if (s.kind === 'compute') {
      answer[s.col] = s.value!;
    }
  }
  return { topNow, changed, answer };
}

/** “从右数第 n 列” */
export function colLabel(col: number, len: number): string {
  return `从右数第 ${len - col} 列`;
}

/** 值的自然读法：进位制内用数字字符，借位后超出用十进制数 */
function fmt(v: number, base: Base): string {
  return v < base ? toDigitChar(v) : String(v);
}

/** 每一步的中文讲解 */
export function narrate(step: Step, base: Base, len: number): string {
  const at = colLabel(step.col, len);
  const d = (v: number) => fmt(v, base);
  switch (step.kind) {
    case 'check':
      return `看${at}：上面是 ${d(step.topVal!)}，下面是 ${d(step.botVal!)}。`;
    case 'no-borrow':
      return `${d(step.topVal!)} ≥ ${d(step.botVal!)}，够减，这一列不用借位。`;
    case 'borrow-source':
      return `${at}是 ${d(step.from!)}，借出 1，还剩 ${d(step.to!)}。`;
    case 'borrow-pass':
      return `${at}是 0，借不出去。它从左边接到 1 当 ${base}，再借 1 给右边，自己留下 ${base - 1}。`;
    case 'borrow-receive':
      return `${at}借到 1，按${BASE_NAMES[base]}“借 1 当 ${base}”，${d(step.from!)} 变成 ${step.to!}。`;
    case 'compute':
      return `${step.topVal} − ${d(step.botVal!)} = ${d(step.value!)}，把 ${d(step.value!)} 写进答案。`;
  }
}
