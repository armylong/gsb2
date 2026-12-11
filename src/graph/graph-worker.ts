// 关系图 Worker：持有全量边索引，负责有界邻域遍历 + 分层初排 + 力导向收敛。
// 主线程只把“当前请求”发来；Worker 不做视图提交，旧请求的回复由主线程按代次丢弃。
// 关闭图形时主线程直接 terminate()，本线程内的所有计算与内存随之回收。

import type { RelationEdge } from '../core/types';
import { RELATION_TYPE_ORDER } from '../core/relations';
import type {
  ComputeWorkerMessage,
  GraphViewData,
  LayoutEdge,
  LayoutNode,
  WorkerReply,
} from './protocol';

interface AdjEntry {
  other: string;
  edge: RelationEdge;
}

interface Vec {
  x: number;
  y: number;
}

const MAX_NODES = 260;
const MAX_EXPAND_PER_NODE = 60;
const MAX_DEPTH = 4;
const LAYER_DX = 168;
const ROW_DY = 54;
const FORCE_ITERATIONS = 110;

// 最小化的 worker 全局类型，避免与 DOM lib 的 self 类型冲突
const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<ComputeWorkerMessage | { kind: 'init'; edges: RelationEdge[] }>) => void) | null;
  postMessage: (message: WorkerReply) => void;
};

let allEdges: RelationEdge[] = [];
let adjacency = new Map<string, AdjEntry[]>();

function typeRank(type: RelationEdge['type']): number {
  const i = RELATION_TYPE_ORDER.indexOf(type);
  return i < 0 ? RELATION_TYPE_ORDER.length : i;
}

function buildIndex(edges: RelationEdge[]): { edgeCount: number; nodeCount: number } {
  allEdges = edges;
  const adj = new Map<string, AdjEntry[]>();
  const nodes = new Set<string>();
  for (const edge of edges) {
    nodes.add(edge.source);
    nodes.add(edge.target);
    let listS = adj.get(edge.source);
    if (!listS) {
      listS = [];
      adj.set(edge.source, listS);
    }
    listS.push({ other: edge.target, edge });
    let listT = adj.get(edge.target);
    if (!listT) {
      listT = [];
      adj.set(edge.target, listT);
    }
    listT.push({ other: edge.source, edge });
  }
  for (const list of adj.values()) {
    list.sort((a, b) => {
      const tr = typeRank(a.edge.type) - typeRank(b.edge.type);
      if (tr !== 0) return tr;
      if (a.edge.id !== b.edge.id) return a.edge.id < b.edge.id ? -1 : 1;
      return a.other < b.other ? -1 : a.other > b.other ? 1 : 0;
    });
  }
  adjacency = adj;
  return { edgeCount: edges.length, nodeCount: nodes.size };
}

function computeView(req: ComputeWorkerMessage): GraphViewData {
  const t0 = performance.now();
  const hiddenTypes = new Set(req.hiddenTypes);
  const expandedSet = new Set(req.expanded);
  const maxDepth = Math.max(1, Math.min(MAX_DEPTH, req.depth));
  const focus = req.focusId;
  const focusAdj = adjacency.get(focus);
  if (!focusAdj) throw new Error(`焦点节点不在关系索引中：${focus}`);

  // ---------- 有界邻域遍历 ----------
  // 默认只展开焦点的直接邻居（第 1 层）；用户点击徽标把某节点加入 expanded 后，
  // 该节点的邻居才进入下一层。全局/单节点容量上限保证大图也有界。
  const layerOf = new Map<string, number>();
  const included = new Set<string>([focus]);
  const layers: string[][] = [[focus]];
  let truncated = false;

  for (let d = 0; d < maxDepth; d++) {
    const current = layers[d];
    if (!current || current.length === 0) break;
    const nextLayer: string[] = [];
    for (const id of current) {
      const isOpen = id === focus || expandedSet.has(id);
      if (!isOpen) continue; // 未展开的分支不向下遍历（折叠语义）
      const list = adjacency.get(id);
      if (!list) continue;
      const candidates: string[] = [];
      for (const entry of list) {
        if (hiddenTypes.has(entry.edge.type)) continue;
        if (!included.has(entry.other)) candidates.push(entry.other);
      }
      const unique = [...new Set(candidates)].sort();
      let picked = unique;
      if (picked.length > MAX_EXPAND_PER_NODE) {
        picked = picked.slice(0, MAX_EXPAND_PER_NODE);
        truncated = true;
      }
      for (const candidate of picked) {
        if (included.size >= MAX_NODES) {
          truncated = true;
          break;
        }
        included.add(candidate);
        layerOf.set(candidate, d + 1);
        nextLayer.push(candidate);
      }
      if (included.size >= MAX_NODES) break;
    }
    if (nextLayer.length === 0) break;
    layers[d + 1] = [...new Set(nextLayer)].sort();
    if (included.size >= MAX_NODES) {
      truncated = true;
      break;
    }
  }

  // ---------- 度数 / 隐藏邻居统计 ----------
  const degreeOf = new Map<string, number>();
  const hiddenOf = new Map<string, number>();
  for (const id of included) {
    const list = adjacency.get(id) ?? [];
    let degree = 0;
    let hidden = 0;
    for (const entry of list) {
      if (hiddenTypes.has(entry.edge.type)) continue;
      degree++;
      if (!included.has(entry.other)) hidden++;
    }
    degreeOf.set(id, degree);
    hiddenOf.set(id, hidden);
  }
  const focusDegree = degreeOf.get(focus) ?? 0;

  // ---------- 分层初始位置 + 重心排序减少交叉 ----------
  const positions = new Map<string, Vec>();
  layers.forEach((layer, d) => {
    const ordered = [...layer];
    if (d > 0) {
      const prevIndex = new Map<string, number>();
      layers[d - 1].forEach((id, i) => prevIndex.set(id, i));
      ordered.sort((a, b) => barycenter(a, prevIndex) - barycenter(b, prevIndex));
    }
    ordered.forEach((id, i) => {
      positions.set(id, { x: d * LAYER_DX, y: (i - (ordered.length - 1) / 2) * ROW_DY });
    });
  });

  function barycenter(id: string, prevIndex: Map<string, number>): number {
    const list = adjacency.get(id) ?? [];
    const vals: number[] = [];
    for (const e of list) {
      const li = prevIndex.get(e.other);
      if (li !== undefined) vals.push(li);
    }
    if (vals.length === 0) return 0;
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  }

  // 暖启动：折叠/切换时保留上一次坐标
  if (req.previous) {
    for (const [id, p] of Object.entries(req.previous)) {
      if (included.has(id) && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        positions.set(id, { x: p.x, y: p.y });
      }
    }
  }

  const layoutStart = performance.now();

  // ---------- 力导向收敛（仅对有界子图，全部在 Worker 线程） ----------
  const nodeIds = [...included];
  const pos: Vec[] = nodeIds.map((id) => positions.get(id) ?? { x: 0, y: 0 });
  const indexOf = new Map(nodeIds.map((id, i) => [id, i]));
  const viewEdges: LayoutEdge[] = [];
  const springs: Array<{ a: number; b: number }> = [];
  for (const edge of allEdges) {
    if (hiddenTypes.has(edge.type)) continue;
    if (!included.has(edge.source) || !included.has(edge.target)) continue;
    viewEdges.push({ id: edge.id, source: edge.source, target: edge.target, type: edge.type });
    springs.push({ a: indexOf.get(edge.source)!, b: indexOf.get(edge.target)! });
  }

  for (let iter = 0; iter < FORCE_ITERATIONS; iter++) {
    const cooling = 0.32 * (1 - iter / FORCE_ITERATIONS) + 0.04;
    const fx = new Float64Array(nodeIds.length);
    const fy = new Float64Array(nodeIds.length);

    // 节点间斥力
    for (let i = 0; i < nodeIds.length; i++) {
      for (let j = i + 1; j < nodeIds.length; j++) {
        let dx = pos[i].x - pos[j].x;
        let dy = pos[i].y - pos[j].y;
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 100) {
          dist2 = 100;
          dx += (Math.random() - 0.5) * 2;
          dy += (Math.random() - 0.5) * 2;
        }
        const dist = Math.sqrt(dist2);
        const force = 1500 / dist;
        const ux = dx / dist;
        const uy = dy / dist;
        fx[i] += ux * force;
        fy[i] += uy * force;
        fx[j] -= ux * force;
        fy[j] -= uy * force;
      }
    }
    // 边弹簧
    for (const s of springs) {
      const dx = pos[s.a].x - pos[s.b].x;
      const dy = pos[s.a].y - pos[s.b].y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const target = 100;
      const force = (dist - target) * 0.02;
      const ux = dx / dist;
      const uy = dy / dist;
      fx[s.a] -= ux * force * dist * 0.1;
      fy[s.a] -= uy * force * dist * 0.1;
      fx[s.b] += ux * force * dist * 0.1;
      fy[s.b] += uy * force * dist * 0.1;
    }
    // 向心弱引力，防止整体漂移
    for (let i = 0; i < nodeIds.length; i++) {
      fx[i] -= pos[i].x * 0.006;
      fy[i] -= pos[i].y * 0.006;
      let dx = fx[i] * cooling;
      let dy = fy[i] * cooling;
      const step = Math.hypot(dx, dy);
      const maxStep = 14;
      if (step > maxStep) {
        dx = (dx / step) * maxStep;
        dy = (dy / step) * maxStep;
      }
      pos[i].x += dx;
      pos[i].y += dy;
    }
  }

  // 居中
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pos) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const nodes: LayoutNode[] = nodeIds.map((id, i) => ({
    id,
    x: pos[i].x - cx,
    y: pos[i].y - cy,
    degree: degreeOf.get(id) ?? 0,
    hiddenNeighbors: hiddenOf.get(id) ?? 0,
    layer: layerOf.get(id) ?? 0,
  }));

  const layoutMs = performance.now() - layoutStart;
  return {
    reqId: req.reqId,
    focusId: focus,
    nodes,
    edges: viewEdges,
    truncated,
    focusDegree,
    computeMs: performance.now() - t0,
    layoutMs,
  };
}

workerScope.onmessage = (ev) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'init') {
      const stats = buildIndex(msg.edges);
      const reply: WorkerReply = { kind: 'ready', ...stats };
      workerScope.postMessage(reply);
    } else if (msg.kind === 'compute') {
      const view = computeView(msg);
      const reply: WorkerReply = { kind: 'view', view };
      workerScope.postMessage(reply);
    }
  } catch (err) {
    const reply: WorkerReply = {
      kind: 'error',
      reqId: 'reqId' in msg ? (msg as ComputeWorkerMessage).reqId : undefined,
      message: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(reply);
  }
};
