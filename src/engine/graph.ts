// 纯函数图引擎：可达性、简单路径枚举、阻断原因分类、检修求解、快照对比
import type {
  BoardAnalysis,
  BoardDef,
  BlockReason,
  NodePath,
  OutletAnalysis,
  OutletDiff,
  RepairResult,
  RepairSuggestion,
  ValveState,
  ValveStates,
} from '../types';

const MAX_PATHS_PER_PAIR = 24;
const MAX_BLOCK_PATHS = 80;

/** 邻接表项 */
interface AdjEntry {
  to: string;
  edgeId: string;
}

const nodeMap = (def: BoardDef) => new Map(def.nodes.map((n) => [n.id, n]));

/**
 * 单根管段 u -> v 方向是否可通行（管段两端可能是阀或单向阀节点）。
 * - 关阀两个方向都不通
 * - 单向阀只允许 checkDir[0] → 阀 → checkDir[1]：
 *   进入阀时来流必须是上游端，离开阀时去向必须是下游端
 */
function edgePass(
  nodes: Map<string, BoardDef['nodes'][number]>,
  states: ValveStates,
  u: string,
  v: string,
): boolean {
  const nu = nodes.get(u)!;
  const nv = nodes.get(v)!;
  const valve = nu.kind === 'valve' ? nu : nv.kind === 'valve' ? nv : null;
  if (valve && states[valve.id] === 'closed') return false;
  if (nv.kind === 'check') return nv.checkDir?.[0] === u;
  if (nu.kind === 'check') return nu.checkDir?.[1] === v;
  return true;
}

/**
 * 按当前阀位构建有向邻接表。
 * - 普通管道双向连通
 * - 关闭的阀不可通过
 * - 单向阀只允许 checkDir[0] -> checkDir[1] 方向通过
 */
function buildAdjacency(def: BoardDef, states: ValveStates) {
  const nodes = nodeMap(def);
  const adj = new Map<string, AdjEntry[]>();
  def.nodes.forEach((n) => adj.set(n.id, []));

  for (const e of def.edges) {
    if (edgePass(nodes, states, e.a, e.b)) adj.get(e.a)!.push({ to: e.b, edgeId: e.id });
    if (edgePass(nodes, states, e.b, e.a)) adj.get(e.b)!.push({ to: e.a, edgeId: e.id });
  }
  return adj;
}

/** 忽略阀位与单向阀方向的纯管路邻接表（用于判断"根本没接线"） */
function buildPlumbingAdjacency(def: BoardDef) {
  const adj = new Map<string, AdjEntry[]>();
  def.nodes.forEach((n) => adj.set(n.id, []));
  for (const e of def.edges) {
    adj.get(e.a)!.push({ to: e.b, edgeId: e.id });
    adj.get(e.b)!.push({ to: e.a, edgeId: e.id });
  }
  return adj;
}

const bfsReachable = (adj: Map<string, AdjEntry[]>, start: string) => {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const { to } of adj.get(cur) ?? []) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push(to);
      }
    }
  }
  return seen;
};

/** DFS 枚举两节点间的全部简单路径（visited 保证不绕圈），超出上限截断 */
function enumerateSimplePaths(
  adj: Map<string, AdjEntry[]>,
  from: string,
  to: string,
  cap: number,
): NodePath[] {
  const results: NodePath[] = [];
  const visited = new Set<string>([from]);
  const stack: string[] = [from];

  const dfs = (cur: string): boolean => {
    if (cur === to) {
      results.push([...stack]);
      return results.length >= cap;
    }
    for (const { to: next } of adj.get(cur) ?? []) {
      if (visited.has(next)) continue;
      visited.add(next);
      stack.push(next);
      if (dfs(next)) return true;
      stack.pop();
      visited.delete(next);
    }
    return false;
  };
  dfs(from);
  return results;
}

/** 找出管路上（阀全开、单向阀双向）某条路径上的全部阻断点 */
function blockersOnPath(def: BoardDef, states: ValveStates, path: NodePath): BlockReason[] {
  const nodes = nodeMap(def);
  const out: BlockReason[] = [];
  for (let i = 0; i < path.length; i++) {
    const n = nodes.get(path[i])!;
    if (n.kind === 'valve' && states[n.id] === 'closed') {
      out.push({
        kind: 'closed-valve',
        nodeId: n.id,
        label: n.label,
        detail: `阀 ${n.label} 关闭着，这条管路被截断`,
      });
    }
    if (n.kind === 'check' && i > 0 && i < path.length - 1) {
      const [up, down] = [path[i - 1], path[i + 1]];
      if (!(n.checkDir?.[0] === up && n.checkDir?.[1] === down)) {
        const dirLabel = n.checkDir
          ? `${nodes.get(n.checkDir[0])?.label ?? n.checkDir[0]} → ${
              nodes.get(n.checkDir[1])?.label ?? n.checkDir[1]
            }`
          : '未知方向';
        out.push({
          kind: 'reversed-check',
          nodeId: n.id,
          label: n.label,
          detail: `单向阀 ${n.label} 方向反了，它只允许 ${dirLabel}`,
        });
      }
    }
  }
  return out;
}

const dedupeReasons = (reasons: BlockReason[]): BlockReason[] => {
  const seen = new Set<string>();
  return reasons.filter((r) => {
    const key = `${r.kind}:${r.nodeId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/** 从每个水源正向可达的节点集合（单向阀不可逆流，故只能正向 BFS） */
function reachableFromSources(def: BoardDef, states: ValveStates) {
  const adj = buildAdjacency(def, states);
  const perSource = new Map<string, Set<string>>();
  for (const s of def.nodes.filter((n) => n.kind === 'source')) {
    perSource.set(s.id, bfsReachable(adj, s.id));
  }
  return perSource;
}

/** 分析单个出口：可达水源、全部走通的路径、走不通的分类原因 */
export function analyzeOutlet(
  def: BoardDef,
  states: ValveStates,
  outletId: string,
): OutletAnalysis {
  const nodes = nodeMap(def);
  const sources = def.nodes.filter((n) => n.kind === 'source');
  const adj = buildAdjacency(def, states);
  const plumbing = buildPlumbingAdjacency(def);

  // 倒查语义 = 正向可达集合中包含该出口的水源（沿有向边，不会逆单向阀）
  const perSource = reachableFromSources(def, states);
  const reachableSources = sources
    .filter((s) => perSource.get(s.id)!.has(outletId))
    .map((s) => s.id);

  const paths = reachableSources.map((sid) => ({
    sourceId: sid,
    // 从水源正向枚举全部简单路径，便于画布高亮
    paths: enumerateSimplePaths(adj, sid, outletId, MAX_PATHS_PER_PAIR),
  }));

  const blocks: BlockReason[] = [];
  if (reachableSources.length === 0) {
    const plumbReach = bfsReachable(plumbing, outletId);
    const plumbedSources = sources.filter((s) => plumbReach.has(s.id));
    if (plumbedSources.length === 0) {
      const outlet = nodes.get(outletId)!;
      blocks.push({
        kind: 'no-wiring',
        nodeId: outletId,
        label: outlet.label,
        detail: `出口 ${outlet.label} 根本没有管路接到任何水源`,
      });
    } else {
      // 管路上有路，逐条路径收集阻断点（关阀 / 反向单向阀）
      let examined = 0;
      for (const s of plumbedSources) {
        const all = enumerateSimplePaths(plumbing, s.id, outletId, MAX_BLOCK_PATHS);
        for (const p of all) {
          blocks.push(...blockersOnPath(def, states, p));
          if (++examined >= MAX_BLOCK_PATHS) break;
        }
      }
    }
  }

  return {
    outletId,
    reachableSources,
    paths,
    blocks: dedupeReasons(blocks),
  };
}

export function analyzeBoard(def: BoardDef, states: ValveStates): BoardAnalysis {
  const outlets: Record<string, OutletAnalysis> = {};
  for (const n of def.nodes.filter((n) => n.kind === 'outlet')) {
    outlets[n.id] = analyzeOutlet(def, states, n.id);
  }
  return { outlets };
}

/** 当前从任一水源可达的节点（用于画布"有水"着色） */
export function wetNodes(def: BoardDef, states: ValveStates): Set<string> {
  const adj = buildAdjacency(def, states);
  const wet = new Set<string>();
  for (const s of def.nodes.filter((n) => n.kind === 'source')) {
    for (const id of bfsReachable(adj, s.id)) wet.add(id);
  }
  return wet;
}

/** 当前实际通水的管段 id（两端节点都在湿区且至少一个方向可通行） */
export function wetEdges(def: BoardDef, states: ValveStates, wet: Set<string>): Set<string> {
  const nodes = nodeMap(def);
  const out = new Set<string>();
  for (const e of def.edges) {
    if (!wet.has(e.a) || !wet.has(e.b)) continue;
    if (edgePass(nodes, states, e.a, e.b) || edgePass(nodes, states, e.b, e.a)) {
      out.add(e.id);
    }
  }
  return out;
}

/**
 * 检修求解：在锁定阀不动的前提下，枚举其余开关阀的组合，
 * 找出让目标出口通水、且指定出口继续隔离的最少改动方案。
 */
export function solveRepair(
  def: BoardDef,
  states: ValveStates,
  locked: Set<string>,
  targetOutlet: string,
  isolatedOutlets: string[],
): RepairResult {
  const valves = def.nodes.filter((n) => n.kind === 'valve');
  const candidates = valves.filter((v) => !locked.has(v.id));
  const reasons: BlockReason[] = [];

  if (candidates.length > 14) {
    return {
      ok: false,
      suggestions: [],
      reasons: [
        {
          kind: 'no-wiring',
          nodeId: targetOutlet,
          label: '求解器',
          detail: '可动阀超过 14 个，组合空间过大，已拒绝求解',
        },
      ],
    };
  }

  const merge = (mask: number): ValveStates => {
    const next: ValveStates = { ...states };
    candidates.forEach((v, i) => {
      next[v.id] = (mask >> i) & 1 ? 'open' : 'closed';
    });
    return next;
  };

  const targetFeasibleMasks: number[] = [];
  const fullFeasible: RepairSuggestion[] = [];

  const total = 1 << candidates.length;
  for (let mask = 0; mask < total; mask++) {
    const next = merge(mask);
    const analysis = analyzeBoard(def, next);
    const target = analysis.outlets[targetOutlet];
    if (!target || target.reachableSources.length === 0) continue;
    targetFeasibleMasks.push(mask);

    const violated = isolatedOutlets.some(
      (id) => (analysis.outlets[id]?.reachableSources.length ?? 0) > 0,
    );
    if (violated) continue;

    const changes = candidates
      .map((v, i) => {
        const to: ValveState = (mask >> i) & 1 ? 'open' : 'closed';
        return { valveId: v.id, label: v.label, to, cur: states[v.id] ?? 'open' };
      })
      .filter((c) => c.to !== c.cur)
      .map(({ valveId, label, to }) => ({ valveId, label, to }));

    fullFeasible.push({
      changes,
      sources: target.reachableSources,
      keptIsolated: isolatedOutlets.filter(
        (id) => (analysis.outlets[id]?.reachableSources.length ?? 0) === 0,
      ),
    });
  }

  if (fullFeasible.length > 0) {
    // 按改动数排序，按改动集合去重，最多保留 6 组
    const seen = new Set<string>();
    const suggestions = fullFeasible
      .sort((a, b) => a.changes.length - b.changes.length)
      .filter((s) => {
        const key = s.changes.map((c) => `${c.valveId}:${c.to}`).sort().join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, 6);
    return { ok: true, suggestions, reasons: [] };
  }

  // ---- 无解，解释卡住的条件 ----
  const nodes = nodeMap(def);
  const plumbing = buildPlumbingAdjacency(def);
  const plumbReach = bfsReachable(plumbing, targetOutlet);
  const hasAnySource = def.nodes
    .filter((n) => n.kind === 'source')
    .some((s) => plumbReach.has(s.id));

  if (!hasAnySource) {
    const outlet = nodes.get(targetOutlet)!;
    reasons.push({
      kind: 'no-wiring',
      nodeId: targetOutlet,
      label: outlet.label,
      detail: `出口 ${outlet.label} 根本没有管路接到水源，拨任何阀都没用`,
    });
    return { ok: false, suggestions: [], reasons };
  }

  if (targetFeasibleMasks.length === 0) {
    // 可动阀全部打开仍不通：剩下的只能是锁住的关阀或反向单向阀
    const best: ValveStates = { ...states };
    candidates.forEach((v) => (best[v.id] = 'open'));
    const bestAnalysis = analyzeOutlet(def, best, targetOutlet);
    reasons.push(...bestAnalysis.blocks);
    if (reasons.length === 0) {
      reasons.push({
        kind: 'closed-valve',
        nodeId: targetOutlet,
        label: nodes.get(targetOutlet)!.label,
        detail: '当前条件下找不到通水组合，请检查锁阀设置',
      });
    }
  } else {
    // 目标本身能通，但任何通法都会破坏隔离要求
    for (const iso of isolatedOutlets) {
      const canKeepDry = targetFeasibleMasks.some((mask) => {
        const a = analyzeBoard(def, merge(mask));
        return (a.outlets[iso]?.reachableSources.length ?? 0) === 0;
      });
      if (!canKeepDry) {
        reasons.push({
          kind: 'constraint-conflict',
          nodeId: iso,
          label: nodes.get(iso)!.label,
          detail: `只要 ${nodes.get(targetOutlet)!.label} 通水，${
            nodes.get(iso)!.label
          } 就一定跟着来水，无法继续隔离`,
        });
      }
    }
  }

  return { ok: false, suggestions: [], reasons };
}

/** 对比两快照下每个出口的供水变化 */
export function diffOutlets(
  before: BoardAnalysis,
  after: BoardAnalysis,
): OutletDiff[] {
  const ids = new Set([...Object.keys(before.outlets), ...Object.keys(after.outlets)]);
  const pathCount = (a: OutletAnalysis | undefined) =>
    a ? a.paths.reduce((sum, p) => sum + p.paths.length, 0) : 0;

  return [...ids].map((outletId) => {
    const b = before.outlets[outletId];
    const a = after.outlets[outletId];
    const beforeSources = b?.reachableSources ?? [];
    const afterSources = a?.reachableSources ?? [];
    const sameSet =
      beforeSources.length === afterSources.length &&
      beforeSources.every((s) => afterSources.includes(s));

    let status: OutletDiff['status'];
    if (beforeSources.length === 0 && afterSources.length === 0) status = 'still-dry';
    else if (beforeSources.length === 0) status = 'gained';
    else if (afterSources.length === 0) status = 'lost';
    else if (!sameSet) status = 'source-changed';
    else status = pathCount(a) > pathCount(b) ? 'path-added' : 'same';

    return {
      outletId,
      status,
      beforeSources,
      afterSources,
      addedPathCount: Math.max(0, pathCount(a) - pathCount(b)),
    };
  });
}
