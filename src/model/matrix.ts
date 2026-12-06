import type { ComponentType, KeyComponent, MatrixDims } from './types.ts';
import { edgeConducts, keyComponentType, keyId } from './types.ts';

/**
 * 把键盘矩阵抽象成有向图：
 * - 节点：行线 R0..Rn、列线 C0..Cm
 * - 按下的键 = 在其行、列节点之间加一条边：
 *   - 无元件（裸开关）：双向边
 *   - 二极管：只在允许方向上加边
 * 扫描某行 r、读某列 c 时，列线通过有向图能到达被驱动的行节点 Rr，
 * 就会读到高电平——无论 r,c 这个键本身有没有按。
 */

export const rowNode = (r: number) => `R${r}`;
export const colNode = (c: number) => `C${c}`;
const isRowNode = (n: string) => n.startsWith('R');

export type AdjMap = Map<string, string[]>;

/** 按下的键集合 -> 有向邻接表 */
export function buildAdjacency(
  dims: MatrixDims,
  components: KeyComponent,
  pressed: Set<string>,
): AdjMap {
  const adj: AdjMap = new Map();
  const add = (a: string, b: string) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a)!.push(b);
  };

  for (let r = 0; r < dims.rows; r++) {
    for (let c = 0; c < dims.cols; c++) {
      const id = keyId(r, c);
      if (!pressed.has(id)) continue;
      const type: ComponentType = keyComponentType(components, id);
      const rn = rowNode(r);
      const cn = colNode(c);
      if (edgeConducts(type, true)) add(rn, cn); // 行 -> 列
      if (edgeConducts(type, false)) add(cn, rn); // 列 -> 行
    }
  }
  return adj;
}

/** BFS：从 start 出发能到达的全部节点 */
export function reachable(adj: AdjMap, start: string): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const next of adj.get(cur) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

export interface PathResult {
  /** 经过的节点，例如 [C1, R0, C0, R1]；不存在通路时为 null */
  nodes: string[] | null;
  /** 路径上逐个跨过的键 id，长度 = nodes.length - 1 */
  crossedKeys: string[];
}

/**
 * 找出从列节点 Cc 到被驱动行节点 Rr 的一条有向路径（BFS，最短），
 * 用于在接线图上追出"幽灵键"是怎么被连通出来的。
 */
export function findPath(
  dims: MatrixDims,
  components: KeyComponent,
  pressed: Set<string>,
  r: number,
  c: number,
): PathResult {
  const adj = buildAdjacency(dims, components, pressed);
  const target = rowNode(r);
  const start = colNode(c);

  const prev = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  let found = false;
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur === target) {
      found = true;
      break;
    }
    for (const next of adj.get(cur) ?? []) {
      if (!prev.has(next)) {
        prev.set(next, cur);
        queue.push(next);
      }
    }
  }
  if (!found) return { nodes: null, crossedKeys: [] };

  const nodes: string[] = [];
  let cur: string | null = target;
  while (cur !== null) {
    nodes.unshift(cur);
    cur = prev.get(cur) ?? null;
  }

  const crossedKeys: string[] = [];
  for (let i = 0; i + 1 < nodes.length; i++) {
    const a = nodes[i];
    const b = nodes[i + 1];
    const rr = Number((isRowNode(a) ? a : b).slice(1));
    const cc = Number((isRowNode(a) ? b : a).slice(1));
    crossedKeys.push(keyId(rr, cc));
  }
  return { nodes, crossedKeys };
}

export interface ScanRead {
  r: number;
  c: number;
  keyId: string;
  /** 该键本身是否被按住 */
  physicallyPressed: boolean;
  /** 控制器在这条列线上是否读到信号 */
  read: boolean;
}

export interface FullScan {
  /** 按扫描顺序（行优先）排列的逐格读数 */
  cells: ScanRead[];
  /** 读到信号的键 id 集合 */
  readSet: Set<string>;
}

/** 完整扫描一遍矩阵：逐行驱动、逐列读取 */
export function fullScan(
  dims: MatrixDims,
  components: KeyComponent,
  pressed: Set<string>,
): FullScan {
  const cells: ScanRead[] = [];
  const readSet = new Set<string>();
  for (let r = 0; r < dims.rows; r++) {
    const driven = rowNode(r);
    // 每条列线分别判断能否经有向图到达被驱动行
    const reach = reachable(buildAdjacency(dims, components, pressed), driven);
    for (let c = 0; c < dims.cols; c++) {
      const id = keyId(r, c);
      const physicallyPressed = pressed.has(id);
      // 从被驱动行出发能到达该列节点，列线上就有信号
      const read = reach.has(colNode(c));
      cells.push({ r, c, keyId: id, physicallyPressed, read });
      if (read) readSet.add(id);
    }
  }
  return { cells, readSet };
}

export type KeyVerdict = 'normal' | 'ghost' | 'missed' | 'idle';

/** 对照"实际按住"与"扫描读到"，给单个键定性 */
export function verdictOf(pressed: boolean, read: boolean): KeyVerdict {
  if (pressed && read) return 'normal';
  if (!pressed && read) return 'ghost';
  if (pressed && !read) return 'missed';
  return 'idle';
}

export interface ScanSummary {
  normal: string[];
  ghost: string[];
  missed: string[];
}

export function summarize(pressed: Set<string>, readSet: Set<string>): ScanSummary {
  const summary: ScanSummary = { normal: [], ghost: [], missed: [] };
  for (const id of readSet) {
    if (pressed.has(id)) summary.normal.push(id);
    else summary.ghost.push(id);
  }
  for (const id of pressed) {
    if (!readSet.has(id)) summary.missed.push(id);
  }
  return summary;
}
