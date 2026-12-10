
import type { ParsedElement } from './parser';
import type { RiskLedger } from './risks';
import type { SanitizeLimits } from './types';

export interface GraphFindings {
  cycleIds: Set<string>;
  cycles: string[][];
  expansionIds: Set<string>;
  referenceCounts: Map<string, number>;
  /** Number of local references pointing at a single id. */
  hottestRef: { id: string; count: number } | null;
}

interface Edge {
  fromKey: string;
  toKey: string;
  /** Root of the reference (element that carried the ref). */
  viaAttribute: string;
}

function textOf(node: ParsedElement): string {
  return node.children.map((c) => (c.type === 'text' ? c.value : '')).join('');
}

const REF_ATTRS = new Set([
  'href', 'xlink:href', 'clip-path', 'mask', 'filter', 'marker-start', 'marker-mid',
  'marker-end', 'fill', 'stroke', 'style', 'in', 'in2',
]);

/**
 * Walk the tree collecting the local `#id` reference graph. Only references
 * between elements defined inside this document are considered; external URLs
 * have already been classified and removed by the attribute filter.
 */
export function analyzeGraph(root: ParsedElement, ledger: RiskLedger, limits: SanitizeLimits): GraphFindings {
  const ids = new Set<string>();
  const edges: Edge[] = [];
  const referenceCounts = new Map<string, number>();
  const anonCounter = { value: 0 };

  const references = (node: ParsedElement): Array<{ target: string; via: string }> => {
    const refs: Array<{ target: string; via: string }> = [];
    for (const attr of node.attrs) {
      const local = attr.name.toLowerCase();
      if (!REF_ATTRS.has(local)) continue;
      if (local === 'style') {
        for (const match of attr.value.matchAll(/url\s*\(\s*(?:"#([^"]+)"|'#([^']+)'|#([^)]+?))\s*\)/gi)) {
          refs.push({ target: (match[1] ?? match[2] ?? match[3]).trim(), via: 'style' });
        }
        continue;
      }
      const value = attr.value.trim();
      let target: string | null = null;
      if ((local === 'href' || local === 'xlink:href') && value.startsWith('#')) target = value.slice(1);
      else if (local === 'in' || local === 'in2') {
        // Filter primitive inputs name another filter by id (SVG 1.1 allows
        // chaining filter elements); a loop here hangs the compositor.
        if (/^[A-Za-z_][A-Za-z0-9_\-]*$/.test(value)) target = value;
      } else {
        const m = value.match(/url\s*\(\s*['"]?#([^'")]+)['"]?\s*\)/i);
        if (m) target = m[1].trim();
      }
      if (target) refs.push({ target, via: attr.name });
    }
    if (localName(node) === 'style') {
      for (const match of textOf(node).matchAll(/url\s*\(\s*['"]?#([^'")]+)['"]?\s*\)/gi)) {
        refs.push({ target: match[1].trim(), via: 'style-block' });
      }
    }
    return refs;
  };

  const visit = (node: ParsedElement, enclosingId: string | null): void => {
    const ownId = node.attrs.find((a) => a.name.toLowerCase() === 'id')?.value.trim() ?? null;
    const scopeKey = ownId ? `#${ownId}` : enclosingId;
    anonCounter.value++;
    const selfKey = ownId ? `#${ownId}` : `anon:${anonCounter.value}`;
    if (ownId) ids.add(ownId);
    for (const ref of references(node)) {
      // A reference expands the nearest id'd ancestor (or the element itself).
      edges.push({ fromKey: scopeKey ?? selfKey, toKey: `#${ref.target}`, viaAttribute: ref.via });
    }
    for (const child of node.children) if (child.type === 'element') visit(child, scopeKey);
  };
  visit(root, null);

  for (const edge of edges) {
    referenceCounts.set(edge.toKey, (referenceCounts.get(edge.toKey) ?? 0) + 1);
  }

  // Cycle detection with iterative DFS over the local reference graph.
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge.toKey.startsWith('#')) continue;
    const list = adjacency.get(edge.fromKey) ?? [];
    list.push(edge.toKey);
    adjacency.set(edge.fromKey, list);
  }

  const cycleIds = new Set<string>();
  const cycles: string[][] = [];
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const stackIndex = new Map<string, number>();

  for (const start of adjacency.keys()) {
    if (state.get(start) === 2) continue;
    const frames: Array<{ node: string; next: number }> = [{ node: start, next: 0 }];
    state.set(start, 1);
    stack.push(start);
    stackIndex.set(start, 0);
    let steps = 0;
    while (frames.length) {
      if (++steps > Math.max(limits.maxExpansionNodes, 10000)) {
        ledger.add('reference-bomb', {
          action: 'neutralized',
          detail: '引用图遍历步数超过上限，剩余引用被断开',
          element: 'reference',
          severity: 'high',
        });
        break;
      }
      const frame = frames[frames.length - 1];
      const neighbors = adjacency.get(frame.node) ?? [];
      if (frame.next >= neighbors.length) {
        state.set(frame.node, 2);
        stack.pop();
        stackIndex.delete(frame.node);
        frames.pop();
        continue;
      }
      const next = neighbors[frame.next++];
      const seen = state.get(next);
      if (seen === 1) {
        const at = stackIndex.get(next);
        if (at !== undefined) {
          const loop = [...stack.slice(at), next];
          if (cycles.length < 64) cycles.push(loop);
          for (const node of loop) cycleIds.add(node.replace(/^#/, ''));
        }
        continue;
      }
      if (seen === 2 || !adjacency.has(next)) continue;
      if (frames.length > Math.min(limits.maxDepth, 200)) {
        // Extremely deep (but acyclic) chain: still an expansion risk.
        cycleIds.add(frame.node.replace(/^#/, ''));
        continue;
      }
      state.set(next, 1);
      stack.push(next);
      stackIndex.set(next, stack.length - 1);
      frames.push({ node: next, next: 0 });
    }
    // Reset grey marks left by early-exit.
    for (const node of stack) state.delete(node);
    stack.length = 0;
    stackIndex.clear();
  }

  // Expansion heuristics. The reference graph is exponential when each node
  // fans out to many repeated copies of another node (`<use>` nested in
  // `<defs>`). Count *rendered multiplicity*, not distinct ids.
  const expansionIds = new Set<string>();
  const expansionReasons = new Map<string, string>();
  const weightCache = new Map<string, number>();
  const cap = Math.min(limits.maxExpansionNodes, 4000);
  const weightOf = (id: string, stack: Set<string>): number => {
    const cached = weightCache.get(id);
    if (cached !== undefined) return cached;
    if (stack.has(id)) return 1;
    const children = adjacency.get(id) ?? [];
    if (children.length === 0) {
      weightCache.set(id, 1);
      return 1;
    }
    stack.add(id);
    let total = 1;
    for (const child of children) {
      total += weightOf(child, stack);
      if (total > cap) {
        total = cap + 1;
        break;
      }
    }
    stack.delete(id);
    weightCache.set(id, total);
    return total;
  };
  const bombCandidates = new Set<string>();
  for (const id of adjacency.keys()) {
    if (!id.startsWith('#')) continue;
    const bare = id.slice(1);
    if (cycleIds.has(bare)) continue;
    if (weightOf(id, new Set()) > cap) bombCandidates.add(id);
  }
  // Report only the outermost bomb entry points so the list stays readable.
  for (const id of bombCandidates) {
    const isInner = [...bombCandidates].some((other) => other !== id && (adjacency.get(other) ?? []).includes(id));
    if (isInner) continue;
    expansionIds.add(id.slice(1));
    expansionReasons.set(id.slice(1), `渲染展开量超过 ${cap} 个节点，属于指数级引用链`);
  }
  let hottestRef: GraphFindings['hottestRef'] = null;
  for (const [id, count] of referenceCounts) {
    if (count > 96 && id.startsWith('#')) {
      expansionIds.add(id.slice(1));
      if (!hottestRef || count > hottestRef.count) hottestRef = { id: id.slice(1), count };
      if (!expansionReasons.has(id.slice(1))) {
        expansionReasons.set(id.slice(1), `被引用 ${count} 次，疑似引用炸弹`);
      }
    }
  }

  for (const id of cycleIds) {
    ledger.add('reference-cycle', {
      action: 'removed',
      detail: `检测到环状引用 id="${id}"，引用已断开以避免渲染卡死`,
      element: 'reference',
      attribute: 'id',
      severity: 'high',
    });
  }
  for (const id of expansionIds) {
    if (cycleIds.has(id)) continue;
    ledger.add('reference-bomb', {
      action: 'neutralized',
      detail: `id="${id}" ${expansionReasons.get(id) ?? '形成膨胀引用链'}，引用展开被限制`,
      element: 'reference',
      attribute: 'id',
      severity: 'high',
    });
  }

  return { cycleIds, cycles, expansionIds, referenceCounts, hottestRef };
}

export function localName(node: ParsedElement): string {
  const colon = node.name.indexOf(':');
  return colon >= 0 ? node.name.slice(colon + 1) : node.name;
}
