import type { Child, Dir, Node, Size, SplitNode } from './types';

export const DIVIDER_PX = 6;
export const COLLAPSED_PX = 30;

export interface PaneMin {
  w: number;
  h: number;
}

/** 由 paneId 查最小尺寸（来自格子注册表） */
export type MinLookup = (paneId: string) => PaneMin;

export const mainOf = (s: Size, dir: Dir): number => (dir === 'row' ? s.w : s.h);

export function genId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'n-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function childMin(c: Child, dir: Dir, minOf: MinLookup): Size {
  if (!c.collapsed) return minSize(c.node, minOf);
  // 折叠后只剩一条恢复条：主轴占固定宽度，交叉轴不再施压
  return dir === 'row' ? { w: COLLAPSED_PX, h: 0 } : { w: 0, h: COLLAPSED_PX };
}

/** 子树在两个方向上的最小可用尺寸（内层约束由此向外层传播） */
export function minSize(node: Node, minOf: MinLookup): Size {
  if (node.kind === 'pane') return minOf(node.paneId);
  const n = node.children.length;
  const dividers = DIVIDER_PX * Math.max(0, n - 1);
  const ms = node.children.map((c) => childMin(c, node.dir, minOf));
  if (node.dir === 'row') {
    return {
      w: ms.reduce((s, m) => s + m.w, 0) + dividers,
      h: ms.reduce((s, m) => Math.max(s, m.h), 0),
    };
  }
  return {
    w: ms.reduce((s, m) => Math.max(s, m.w), 0),
    h: ms.reduce((s, m) => s + m.h, 0) + dividers,
  };
}

/**
 * 把 split 的可用主轴长度分配成各子的像素尺寸。
 * 折叠子取固定条宽，其余按权重分配并注水式收紧到各自最小值。
 * 若最小值之和都放不下，返回 null —— 调用方应退化为同组切换（标签页）。
 */
export function computeSizes(split: SplitNode, avail: number, minOf: MinLookup): number[] | null {
  const n = split.children.length;
  if (n === 0) return [];
  const dir = split.dir;
  const mins = split.children.map((c) =>
    c.collapsed ? COLLAPSED_PX : mainOf(minSize(c.node, minOf), dir),
  );
  const dividers = DIVIDER_PX * (n - 1);
  const totalMin = mins.reduce((a, b) => a + b, 0) + dividers;
  if (totalMin > avail) return null;

  const alloc = new Array<number>(n).fill(0);
  let free = avail - dividers;
  split.children.forEach((c, i) => {
    if (c.collapsed) {
      alloc[i] = COLLAPSED_PX;
      free -= COLLAPSED_PX;
    }
  });

  let active = split.children.map((_, i) => i).filter((i) => !split.children[i].collapsed);
  while (active.length > 0) {
    const wSum = active.reduce((s, i) => s + Math.max(split.children[i].size, 1e-4), 0);
    const clamped: number[] = [];
    for (const i of active) {
      const w = Math.max(split.children[i].size, 1e-4);
      alloc[i] = free * (w / wSum);
      if (alloc[i] < mins[i]) clamped.push(i);
    }
    if (clamped.length === 0) break;
    for (const i of clamped) {
      alloc[i] = mins[i];
      free -= mins[i];
    }
    active = active.filter((i) => !clamped.includes(i));
  }
  return alloc;
}

/** 不可变地更新树中某个 split */
export function updateSplit(root: Node, splitId: string, fn: (s: SplitNode) => SplitNode): Node {
  if (root.kind === 'split') {
    if (root.id === splitId) return fn(root);
    return {
      ...root,
      children: root.children.map((c) => ({ ...c, node: updateSplit(c.node, splitId, fn) })),
    };
  }
  return root;
}

/**
 * 拖动（或键盘调整）index 号隔板：只影响相邻两格，
 * 两侧各自受其子树最小尺寸约束 —— 被内层卡住时隔板停在恰好卡住的位置。
 * px 为当前各子的实际像素尺寸（来自 computeSizes）。
 */
export function applyDividerDrag(
  split: SplitNode,
  index: number,
  px: number[],
  delta: number,
  minOf: MinLookup,
): SplitNode {
  const a = split.children[index];
  const b = split.children[index + 1];
  if (!a || !b || a.collapsed || b.collapsed) return split;
  const dir = split.dir;
  const minA = mainOf(minSize(a.node, minOf), dir);
  const minB = mainOf(minSize(b.node, minOf), dir);
  const pa = px[index];
  const pb = px[index + 1];
  if (!(pa > 0) || !(pb > 0)) return split;
  const d = Math.min(Math.max(delta, minA - pa), pb - minB);
  if (!Number.isFinite(d) || d === 0) return split;
  const wSum = a.size + b.size;
  const pSum = pa + pb;
  const na = wSum * ((pa + d) / pSum);
  const children = split.children.slice();
  children[index] = { ...a, size: na };
  children[index + 1] = { ...b, size: wSum - na };
  return { ...split, children };
}

/** 折叠/展开 split 的某个子。展开时找回折叠前的权重。 */
export function toggleCollapseInSplit(split: SplitNode, index: number): SplitNode {
  const c = split.children[index];
  if (!c) return split;
  const children = split.children.slice();
  if (c.collapsed) {
    const size = c.savedSize > 0 ? c.savedSize : 1;
    children[index] = { ...c, collapsed: false, size };
  } else {
    children[index] = {
      ...c,
      collapsed: true,
      savedSize: c.size > 0 ? c.size : c.savedSize,
    };
  }
  return { ...split, children };
}

/** 按 paneId 折叠/展开（供格子标题栏的按钮使用） */
export function togglePaneCollapse(root: Node, paneId: string): Node {
  if (root.kind === 'split') {
    const idx = root.children.findIndex(
      (c) => c.node.kind === 'pane' && c.node.paneId === paneId,
    );
    if (idx >= 0) return toggleCollapseInSplit(root, idx);
    return {
      ...root,
      children: root.children.map((c) => ({ ...c, node: togglePaneCollapse(c.node, paneId) })),
    };
  }
  return root;
}

/** 交换两个格子的位置（各自占据对方的槽位，尺寸关系随槽位保留） */
export function swapPanes(root: Node, a: string, b: string): Node {
  if (root.kind === 'pane') {
    if (root.paneId === a) return { ...root, paneId: b };
    if (root.paneId === b) return { ...root, paneId: a };
    return root;
  }
  return {
    ...root,
    children: root.children.map((c) => ({ ...c, node: swapPanes(c.node, a, b) })),
  };
}

export function collectPaneIds(root: Node): string[] {
  if (root.kind === 'pane') return [root.paneId];
  return root.children.flatMap((c) => collectPaneIds(c.node));
}
