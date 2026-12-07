import { Claim, Dispute, PersonRecord } from './data';

/** 一次“认作同一人”的记录；active=false 表示后来又被拆开 */
export interface Merge {
  id: string;
  a: string;
  b: string;
  active: boolean;
}

export interface DisputeState {
  /** undecided 表示暂时不定；0/1 表示采信 dispute.claimIds 中的哪一条 */
  choice: 'undecided' | 0 | 1;
  /** 做出该决定时处于生效状态的合并 id，拆开这些合并时该项需要复核 */
  duringMergeIds: string[];
}

export interface ReviewItem {
  id: string;
  text: string;
  done: boolean;
}

export interface Groups {
  /** 记录 id -> 所在“同一人”分组的 id */
  rootOf: Map<string, string>;
  /** 分组 id -> 组内记录 id 列表 */
  members: Map<string, string[]>;
}

export interface Edge {
  claim: Claim;
  from: string;
  to: string;
  /** trusted: 正在采信；undecided: 属于暂未定的分歧，仅虚线展示 */
  status: 'trusted' | 'undecided';
}

export function buildGroups(records: PersonRecord[], merges: Merge[]): Groups {
  const parent = new Map<string, string>();
  records.forEach((r) => parent.set(r.id, r.id));
  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = x;
    while (parent.get(cur) !== cur) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  for (const m of merges.filter((m) => m.active)) {
    const ra = find(m.a);
    const rb = find(m.b);
    if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
  }
  const rootOf = new Map<string, string>();
  const members = new Map<string, string[]>();
  for (const r of records) {
    const root = find(r.id);
    rootOf.set(r.id, root);
    if (!members.has(root)) members.set(root, []);
    members.get(root)!.push(r.id);
  }
  return { rootOf, members };
}

export type ClaimStatus = 'trusted' | 'undecided' | 'rejected';

/** 根据分歧的采信状态，给每条说法定性 */
export function claimStatusMap(
  claims: Claim[],
  disputes: Dispute[],
  states: Record<string, DisputeState>
): Map<string, ClaimStatus> {
  const map = new Map<string, ClaimStatus>(claims.map((c) => [c.id, 'trusted']));
  for (const d of disputes) {
    const st = states[d.id];
    if (!st || st.choice === 'undecided') {
      d.claimIds.forEach((id) => map.set(id, 'undecided'));
    } else {
      d.claimIds.forEach((id, i) => map.set(id, i === st.choice ? 'trusted' : 'rejected'));
    }
  }
  return map;
}

/** 在亲子有向图上找一个循环，返回完整的一圈（首尾为同一节点）；无循环返回 null */
export function findCycle(nodes: string[], parentEdges: { from: string; to: string }[]): string[] | null {
  const adj = new Map<string, string[]>();
  for (const e of parentEdges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from)!.push(e.to);
  }
  const state = new Map<string, number>(); // 1=在栈中 2=已完成
  const stack: string[] = [];
  let cycle: string[] | null = null;
  const dfs = (u: string) => {
    if (cycle) return;
    state.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      if (cycle) return;
      const s = state.get(v) ?? 0;
      if (s === 0) dfs(v);
      else if (s === 1) {
        cycle = [...stack.slice(stack.indexOf(v)), v];
        return;
      }
    }
    stack.pop();
    state.set(u, 2);
  };
  for (const n of nodes) {
    if (cycle) break;
    if ((state.get(n) ?? 0) === 0) dfs(n);
  }
  return cycle;
}

/**
 * 在正在采信的事实上找 from 到 to 的短路径（最多 limit 条，
 * 长度不超过最短路 + 1），每条路径是一串边。
 */
export function findPaths(edges: Edge[], from: string, to: string, limit = 2): Edge[][] {
  if (from === to) return [];
  const adj = new Map<string, { to: string; edge: Edge }[]>();
  const add = (a: string, b: string, edge: Edge) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a)!.push({ to: b, edge });
  };
  edges.forEach((e) => {
    add(e.from, e.to, e);
    add(e.to, e.from, e);
  });
  const dist = new Map<string, number>([[from, 0]]);
  const queue = [from];
  while (queue.length) {
    const u = queue.shift()!;
    for (const { to: v } of adj.get(u) ?? []) {
      if (!dist.has(v)) {
        dist.set(v, dist.get(u)! + 1);
        queue.push(v);
      }
    }
  }
  const d = dist.get(to);
  if (d === undefined) return [];
  const results: Edge[][] = [];
  const visit = (u: string, path: Edge[], seen: Set<string>) => {
    if (results.length >= 10) return;
    if (path.length > d + 1) return;
    if (u === to && path.length > 0) {
      results.push([...path]);
      return;
    }
    for (const { to: v, edge } of adj.get(u) ?? []) {
      if (seen.has(v)) continue;
      seen.add(v);
      path.push(edge);
      visit(v, path, seen);
      path.pop();
      seen.delete(v);
    }
  };
  visit(from, [], new Set([from]));
  return results.sort((a, b) => a.length - b.length).slice(0, limit);
}

/** 分组的显示名：组内记录的署名去重后用「＝」连接 */
export function groupLabel(records: PersonRecord[], memberIds: string[]): string {
  const names = memberIds.map((id) => records.find((r) => r.id === id)?.name ?? id);
  return [...new Set(names)].join('＝');
}

/** 分组的全部叫法（署名之外的别名，去重） */
export function groupAliases(records: PersonRecord[], memberIds: string[]): string[] {
  const names = new Set(memberIds.map((id) => records.find((r) => r.id === id)?.name));
  const out: string[] = [];
  for (const id of memberIds) {
    const r = records.find((r) => r.id === id);
    if (!r) continue;
    for (const a of r.aliases) {
      if (!names.has(a) && !out.includes(a)) out.push(a);
    }
  }
  return out;
}

export function groupHasUnnamed(records: PersonRecord[], memberIds: string[]): boolean {
  return memberIds.some((id) => records.find((r) => r.id === id)?.unnamed);
}

export function groupManuBadge(records: PersonRecord[], memberIds: string[]): string {
  const set = new Set(memberIds.map((id) => records.find((r) => r.id === id)?.manuscriptId));
  if (set.size === 2) return '甲+乙';
  return set.has('A') ? '甲' : '乙';
}

/** 把一条说法写成一句中文说明 */
export function claimProse(c: Claim, groups: Groups, records: PersonRecord[]): string {
  const s = groupLabel(records, groups.members.get(groups.rootOf.get(c.subject)!)!);
  const o = groupLabel(records, groups.members.get(groups.rootOf.get(c.object)!)!);
  return c.type === 'parent' ? `${s} 是 ${o} 的长辈（亲子）` : `${s} 与 ${o} 是伴侣`;
}
