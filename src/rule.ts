import { Fraction, ONE, ZERO, fAdd, fMul, frac } from './fraction';

export type Color = 'red' | 'blue' | 'green';
export const COLORS: Color[] = ['red', 'blue', 'green'];

export const COLOR_LABEL: Record<Color, string> = {
  red: '红',
  blue: '蓝',
  green: '绿',
};

export const COLOR_HEX: Record<Color, string> = {
  red: '#e5484d',
  blue: '#3e7bfa',
  green: '#30a46c',
};

export type BoxId = 'A' | 'B';

/** 每个盒子里三种颜色各自的颗数（0 表示没有这种颜色） */
export type BoxState = Record<Color, number>;

export interface StepRule {
  /** 这一步从哪个盒子抽；byPrev 表示按上一步抽到的颜色决定 */
  box: BoxId | 'byPrev';
  /** box 为 byPrev 时：上一步抽到某色 → 这一步去哪个盒子 */
  follow: Record<Color, BoxId>;
  /** 抽完是否放回 */
  replace: boolean;
}

export interface Rule {
  boxes: Record<BoxId, BoxState>;
  steps: StepRule[]; // 1~3 步
}

export function boxTotal(b: BoxState): number {
  return b.red + b.blue + b.green;
}

export function cloneBoxes(boxes: Record<BoxId, BoxState>): Record<BoxId, BoxState> {
  return { A: { ...boxes.A }, B: { ...boxes.B } };
}

/** 树上的一条边：某一步的一种结果（抽到某色，或遇到空盒） */
export interface TreeNode {
  id: string;
  step: number; // 第几步，1 起
  box: BoxId;
  /** 抽前这个盒子的状态（用于"抽前盒子里剩几颗"） */
  before: BoxState;
  /** 抽到的颜色；empty 为 true 时是空盒结局 */
  color: Color | null;
  empty: boolean;
  /** 这一步的条件概率（空盒结局恒为 1） */
  prob: Fraction;
  /** 从开头走到这里的累计概率 */
  cumProb: Fraction;
  /** 走完这一步后两个盒子的状态 */
  after: Record<BoxId, BoxState>;
  children: TreeNode[];
}

let nodeSeq = 0;

function enumerateStep(
  rule: Rule,
  stepIdx: number,
  states: Record<BoxId, BoxState>,
  prevColor: Color | null,
  cumProb: Fraction,
): TreeNode[] {
  if (stepIdx >= rule.steps.length) return [];
  const step = rule.steps[stepIdx];
  const box: BoxId = step.box === 'byPrev' ? step.follow[prevColor as Color] : step.box;
  const before = states[box];
  const total = boxTotal(before);
  const stepNo = stepIdx + 1;

  if (total === 0) {
    // 空盒：整条路在此终止，本身概率为 1（前面步骤的概率已经乘进 cumProb）
    return [
      {
        id: `n${nodeSeq++}`,
        step: stepNo,
        box,
        before: { ...before },
        color: null,
        empty: true,
        prob: ONE,
        cumProb,
        after: cloneBoxes(states),
        children: [],
      },
    ];
  }

  const nodes: TreeNode[] = [];
  for (const color of COLORS) {
    const count = before[color];
    if (count === 0) continue;
    const p = frac(count, total);
    const nextStates = cloneBoxes(states);
    if (!step.replace) nextStates[box][color] -= 1;
    const cum = fMul(cumProb, p);
    nodes.push({
      id: `n${nodeSeq++}`,
      step: stepNo,
      box,
      before: { ...before },
      color,
      empty: false,
      prob: p,
      cumProb: cum,
      after: nextStates,
      children: enumerateStep(rule, stepIdx + 1, nextStates, color, cum),
    });
  }
  return nodes;
}

/** 枚举整棵概率树（同色珠子合并为一支） */
export function buildTree(rule: Rule): TreeNode[] {
  nodeSeq = 0;
  return enumerateStep(rule, 0, cloneBoxes(rule.boxes), null, ONE);
}

/** 收集所有叶子（完整走完全部步骤的路径 + 空盒终止的路径） */
export function collectLeaves(nodes: TreeNode[]): TreeNode[] {
  const leaves: TreeNode[] = [];
  const walk = (ns: TreeNode[]) => {
    for (const n of ns) {
      if (n.children.length === 0) leaves.push(n);
      else walk(n.children);
    }
  };
  walk(nodes);
  return leaves;
}

/** 从根到某节点的路径（含该节点）。找不到返回 null */
export function pathTo(nodes: TreeNode[], id: string): TreeNode[] | null {
  for (const n of nodes) {
    if (n.id === id) return [n];
    const sub = pathTo(n.children, id);
    if (sub) return [n, ...sub];
  }
  return null;
}

/** 所有叶子概率之和（应当恒等于 1） */
export function totalLeafProb(nodes: TreeNode[]): Fraction {
  return collectLeaves(nodes).reduce((acc, leaf) => fAdd(acc, leaf.cumProb), ZERO);
}

/** 一条叶路径上第 step 步的事件描述（用于实验结果对照） */
export function outcomeKeyOfPath(path: TreeNode[]): string {
  return path
    .map((n) => (n.empty ? '空盒' : COLOR_LABEL[n.color as Color]))
    .join('→');
}

/** 规则的文字摘要，给实验批次做标签 */
export function ruleSummary(rule: Rule): string {
  const box = (id: BoxId) => {
    const b = rule.boxes[id];
    const parts = COLORS.filter((c) => b[c] > 0).map((c) => `${COLOR_LABEL[c]}${b[c]}`);
    return `盒${id}{${parts.length ? parts.join(' ') : '空'}}`;
  };
  const steps = rule.steps
    .map((s, i) => {
      const where =
        s.box === 'byPrev'
          ? `按上一步颜色(${COLORS.map((c) => `${COLOR_LABEL[c]}→${s.follow[c]}`).join(' ')})`
          : `盒${s.box}`;
      return `第${i + 1}步${where}${s.replace ? '放回' : '不放回'}`;
    })
    .join('；');
  return `${box('A')} ${box('B')} ｜ ${steps}`;
}
