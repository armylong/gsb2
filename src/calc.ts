import type { ChainDef, DimDef, DimOverride, Drawing } from './model';
import { parseValue } from './exact';

const FIELD_LABELS = { nominal: '名义值', tolPlus: '上偏差', tolMinus: '下偏差' } as const;
const FIELDS = ['nominal', 'tolPlus', 'tolMinus'] as const;

export interface ResolvedDim {
  def: DimDef;
  nominal?: bigint;
  tolPlus?: bigint;
  tolMinus?: bigint;
  missing: string[]; // 如 ['名义值'] / ['下偏差(无法解析)']
}

/** 图注 + 方案覆盖 → 解析后的精确值；任何一项缺失或无法解析都记入 missing */
export function resolveDim(def: DimDef, ov?: DimOverride): ResolvedDim {
  const out: ResolvedDim = { def, missing: [] };
  for (const k of FIELDS) {
    const raw = ov && ov[k] !== undefined ? ov[k] : def[k];
    if (raw === undefined || raw.trim() === '') {
      out.missing.push(FIELD_LABELS[k]);
      continue;
    }
    const v = parseValue(raw, def.unit);
    if (v === null) {
      out.missing.push(`${FIELD_LABELS[k]}(无法解析)`);
      continue;
    }
    out[k] = v;
  }
  return out;
}

export interface PathEdge {
  dimId: string;
  sign: 1 | -1; // +1 沿标注方向，-1 反向使用
}

/** 在尺寸图上找 from→to 的一条最短路径（BFS），找不到返回 null */
export function findPath(drawing: Drawing, from: string, to: string): PathEdge[] | null {
  if (from === to) return [];
  const adj = new Map<string, { dimId: string; next: string; sign: 1 | -1 }[]>();
  const add = (a: string, e: { dimId: string; next: string; sign: 1 | -1 }) => {
    const l = adj.get(a) ?? [];
    l.push(e);
    adj.set(a, l);
  };
  for (const d of drawing.dims) {
    add(d.from, { dimId: d.id, next: d.to, sign: 1 });
    add(d.to, { dimId: d.id, next: d.from, sign: -1 });
  }
  const prev = new Map<string, { dimId: string; sign: 1 | -1; fromNode: string }>();
  const visited = new Set([from]);
  const queue = [from];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const e of adj.get(cur) ?? []) {
      if (visited.has(e.next)) continue;
      visited.add(e.next);
      prev.set(e.next, { dimId: e.dimId, sign: e.sign, fromNode: cur });
      if (e.next === to) {
        const path: PathEdge[] = [];
        let node = to;
        while (node !== from) {
          const p = prev.get(node)!;
          path.unshift({ dimId: p.dimId, sign: p.sign });
          node = p.fromNode;
        }
        return path;
      }
      queue.push(e.next);
    }
  }
  return null;
}

export interface ChainStep {
  dimId: string;
  label: string;
  sign: 1 | -1;
  nominal?: bigint; // 已带符号的贡献值
  min?: bigint;
  max?: bigint;
  missing: string[];
}

export interface ChainResult {
  chainId: string;
  pathFound: boolean;
  steps: ChainStep[];
  complete: boolean;
  missingSummary: string[]; // 如 'D2 下偏差'
  nominal?: bigint;
  min?: bigint;
  max?: bigint;
  judgment?: 'OK' | 'NG'; // 仅在设置了要求且链完整时给出；界限按包含处理
}

export function computeChain(
  drawing: Drawing,
  chain: ChainDef,
  overrides: Record<string, DimOverride>,
): ChainResult {
  const path = findPath(drawing, chain.from, chain.to);
  if (!path) {
    return { chainId: chain.id, pathFound: false, steps: [], complete: false, missingSummary: [] };
  }
  const steps: ChainStep[] = [];
  const missingSummary: string[] = [];
  let complete = true;
  let n = 0n;
  let lo = 0n;
  let hi = 0n;
  for (const pe of path) {
    const def = drawing.dims.find(d => d.id === pe.dimId)!;
    const r = resolveDim(def, overrides[def.id]);
    const step: ChainStep = { dimId: def.id, label: def.label, sign: pe.sign, missing: r.missing };
    if (r.missing.length === 0) {
      const dLo = r.nominal! - r.tolMinus!;
      const dHi = r.nominal! + r.tolPlus!;
      if (pe.sign === 1) {
        step.nominal = r.nominal!;
        step.min = dLo;
        step.max = dHi;
      } else {
        step.nominal = -r.nominal!;
        step.min = -dHi;
        step.max = -dLo;
      }
      n += step.nominal;
      lo += step.min;
      hi += step.max;
    } else {
      complete = false;
      for (const m of r.missing) missingSummary.push(`${def.label} ${m}`);
    }
    steps.push(step);
  }
  const res: ChainResult = { chainId: chain.id, pathFound: true, steps, complete, missingSummary };
  if (complete) {
    res.nominal = n;
    res.min = lo;
    res.max = hi;
    const specMin = chain.specMin ? parseValue(chain.specMin, 'mm') : null;
    const specMax = chain.specMax ? parseValue(chain.specMax, 'mm') : null;
    if (specMin !== null || specMax !== null) {
      // 判定用精确值，界限包含在内：min >= specMin 且 max <= specMax
      res.judgment =
        (specMin === null || lo >= specMin) && (specMax === null || hi <= specMax) ? 'OK' : 'NG';
    }
  }
  return res;
}

export interface CompareStep {
  dimId: string;
  label: string;
  net: number; // A−B 中的净系数：0 表示共用且抵消
  shared: boolean; // 两条路径都经过该尺寸
  cancelled: boolean; // 共用且净系数为 0
  nominal?: bigint;
  min?: bigint;
  max?: bigint;
  missing: string[];
}

export interface CompareResult {
  pathsFound: boolean;
  steps: CompareStep[];
  complete: boolean;
  nominal?: bigint;
  min?: bigint;
  max?: bigint;
}

/**
 * 链 A 减链 B：同一尺寸是同一个物理量，按净系数合并，
 * 两条路径共用的尺寸若系数相抵则完全抵消，不作为两个独立误差叠加。
 */
export function compareChains(
  drawing: Drawing,
  a: ChainDef,
  b: ChainDef,
  overrides: Record<string, DimOverride>,
): CompareResult {
  const pa = findPath(drawing, a.from, a.to);
  const pb = findPath(drawing, b.from, b.to);
  const net = new Map<string, number>();
  if (pa) for (const e of pa) net.set(e.dimId, (net.get(e.dimId) ?? 0) + e.sign);
  if (pb) for (const e of pb) net.set(e.dimId, (net.get(e.dimId) ?? 0) - e.sign);
  const inA = new Set((pa ?? []).map(e => e.dimId));
  const inB = new Set((pb ?? []).map(e => e.dimId));

  const steps: CompareStep[] = [];
  let complete = pa !== null && pb !== null;
  let n = 0n;
  let lo = 0n;
  let hi = 0n;
  for (const [dimId, k] of net) {
    const def = drawing.dims.find(d => d.id === dimId)!;
    const r = resolveDim(def, overrides[dimId]);
    const shared = inA.has(dimId) && inB.has(dimId);
    const step: CompareStep = {
      dimId,
      label: def.label,
      net: k,
      shared,
      cancelled: shared && k === 0,
      missing: k === 0 ? [] : r.missing,
    };
    if (k !== 0) {
      if (r.missing.length === 0) {
        const kk = BigInt(k);
        const dLo = r.nominal! - r.tolMinus!;
        const dHi = r.nominal! + r.tolPlus!;
        step.nominal = r.nominal! * kk;
        if (k > 0) {
          step.min = dLo * kk;
          step.max = dHi * kk;
        } else {
          step.min = dHi * kk;
          step.max = dLo * kk;
        }
        n += step.nominal;
        lo += step.min;
        hi += step.max;
      } else {
        complete = false;
      }
    }
    steps.push(step);
  }
  const res: CompareResult = { pathsFound: pa !== null && pb !== null, steps, complete };
  if (complete) {
    res.nominal = n;
    res.min = lo;
    res.max = hi;
  }
  return res;
}
