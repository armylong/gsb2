/**
 * 分段与归段：所有数值先量化到 4 位小数，边界也量化后参与比较，
 * 保证「相同的数一定落在同一段」不会因浮点误差被拆开。
 *
 * 区间约定：除最后一段外左含右不含 [lo, hi)；最后一段两端都含 [lo, hi]。
 * 单值数据（所有有数据的区块同值）退化为 [v, v]。
 */

import type { Metric, MonthId, Reading, ReadingState } from './model.ts';

export const QUANT = 1e4;
export const quant = (v: number) => Math.round(v * QUANT) / QUANT;

export type BinMethod = 'equal' | 'quantile' | 'manual';

export interface Bin {
  lo: number;
  hi: number;
  loInc: boolean;
  hiInc: boolean;
}

export interface Scale {
  method: BinMethod;
  requested: number;
  /** 实际出来的区间（空段会并入相邻段） */
  bins: Bin[];
  /** 被并入的空段，仅作说明 */
  dropped: Bin[];
  singleton: boolean;
}

export interface ManualResult {
  ok: boolean;
  scale: Scale | null;
  edges: number[];
  error?: string;
}

export const MAX_BINS = 5;

export function inBin(bin: Bin, value: number): boolean {
  const v = quant(value);
  const low = bin.loInc ? v >= bin.lo : v > bin.lo;
  const high = bin.hiInc ? v <= bin.hi : v < bin.hi;
  return low && high;
}

export function assignIndex(scale: Scale, value: number): number | null {
  for (let i = 0; i < scale.bins.length; i++) {
    if (inBin(scale.bins[i], value)) return i;
  }
  return null;
}

function binsFromEdges(edgesIn: number[]): Bin[] {
  const edges = [...new Set(edgesIn.map(quant))].sort((a, b) => a - b);
  if (edges.length <= 1) {
    return edges.length === 1 ? [{ lo: edges[0], hi: edges[0], loInc: true, hiInc: true }] : [];
  }
  return edges.slice(0, -1).map((lo, i) => ({
    lo,
    hi: edges[i + 1],
    loInc: true,
    hiInc: i === edges.length - 2,
  }));
}

/**
 * 等宽 / 数量分段的空段处理：把空段并入相邻段，而不是直接删掉，
 * 这样剩下的段仍首尾相接，图例与地图不会出现断档。
 * 返回的段数即「实际出来的区间数」。
 */
function mergeEmpty(binsIn: Bin[], values: number[]): { bins: Bin[]; dropped: Bin[] } {
  const bins = binsIn.map((b) => ({ ...b }));
  const dropped: Bin[] = [];
  if (values.length === 0) return { bins: [], dropped };
  let changed = true;
  while (changed && bins.length > 1) {
    changed = false;
    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i];
      const n = values.reduce((acc, v) => acc + (inBin(bin, v) ? 1 : 0), 0);
      if (n > 0) continue;
      dropped.push(bin);
      if (i === 0) {
        bins[1] = { ...bins[1], lo: bin.lo, loInc: bin.loInc };
      } else {
        bins[i - 1] = { ...bins[i - 1], hi: bin.hi, hiInc: bin.hiInc };
      }
      bins.splice(i, 1);
      changed = true;
      break;
    }
  }
  return { bins, dropped };
}

/** 等宽：从数据的最小值到最大值均分。空段并入相邻段，并报告实际段数。 */
export function equalWidthScale(valuesIn: number[], requestedIn: number): Scale {
  const requested = Math.max(1, Math.min(MAX_BINS, Math.round(requestedIn)));
  const values = valuesIn.map(quant).sort((a, b) => a - b);
  if (values.length === 0) {
    return { method: 'equal', requested, bins: [], dropped: [], singleton: false };
  }
  const min = values[0];
  const max = values[values.length - 1];
  const singleton = min === max;
  const step = singleton ? 0 : (max - min) / requested;
  const edges: number[] = [];
  for (let i = 0; i <= requested; i++) {
    edges.push(singleton ? min : quant(min + step * i));
  }
  // 极窄数据可能因量化产生重复边界，去重后再形成区间
  const all = binsFromEdges(edges);
  const { bins, dropped } = mergeEmpty(all, values);
  return { method: 'equal', requested, bins, dropped, singleton: singleton || bins.length === 1 };
}

/**
 * 按有数据的区块数量分段：每段尽量装同样多的区块。
 * 切点若落在并列值中间，把并列值整体留在同一段——宁可少一段，
 * 也不把相同的数涂成两种颜色。实际段数可能少于请求段数。
 */
export function quantileScale(valuesIn: number[], requestedIn: number): Scale {
  const requested = Math.max(1, Math.min(MAX_BINS, Math.round(requestedIn)));
  const values = valuesIn.map(quant).sort((a, b) => a - b);
  const n = values.length;
  if (n === 0) return { method: 'quantile', requested, bins: [], dropped: [], singleton: false };
  const min = values[0];
  const max = values[n - 1];
  if (min === max) {
    return {
      method: 'quantile',
      requested,
      bins: [{ lo: min, hi: max, loInc: true, hiInc: true }],
      dropped: [],
      singleton: true,
    };
  }
  const edges: number[] = [min];
  for (let i = 1; i < requested; i++) {
    const pos = Math.round((i * n) / requested);
    if (pos <= 0 || pos >= n) continue;
    const cut = values[pos];
    if (cut > edges[edges.length - 1]) edges.push(cut);
  }
  if (max > edges[edges.length - 1]) edges.push(max);
  const all = binsFromEdges(edges);
  const { bins, dropped } = mergeEmpty(all, values);
  return { method: 'quantile', requested, bins, dropped, singleton: bins.length === 1 };
}

export function parseEdges(text: string): { edges: number[]; error?: string } {
  const parts = text
    .split(/[,，;；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return { edges: [], error: '还没有边界值：请至少输入两个数。' };
  if (parts.length < 2) return { edges: [], error: '至少需要两个边界值才能形成一段。' };
  if (parts.length > MAX_BINS + 1) {
    return {
      edges: [],
      error: `手工最多 ${MAX_BINS} 段（${MAX_BINS + 1} 个边界）——再多色阶就分不清了。`,
    };
  }
  const edges: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const raw = parts[i];
    if (!/^-?\d+(\.\d+)?$/.test(raw)) {
      return { edges: [], error: `第 ${i + 1} 个边界「${raw}」不是数字。` };
    }
    const v = quant(Number(raw));
    if (!Number.isFinite(v)) {
      return { edges: [], error: `第 ${i + 1} 个边界「${raw}」不是有效数字。` };
    }
    edges.push(v);
  }
  for (let i = 0; i < edges.length - 1; i++) {
    if (edges[i] === edges[i + 1]) {
      return {
        edges,
        error: `第 ${i + 1} 与第 ${i + 2} 个边界相等（${fmtEdge(edges[i])}）：上下界相等的区间无法着色，请拉开或删掉一个。`,
      };
    }
    if (edges[i] > edges[i + 1]) {
      return {
        edges,
        error: `边界必须从低到高：第 ${i + 1} 个（${fmtEdge(edges[i])}）大于第 ${i + 2} 个（${fmtEdge(edges[i + 1])}）。`,
      };
    }
  }
  return { edges };
}

export function manualScale(text: string): ManualResult {
  const parsed = parseEdges(text);
  if (parsed.error) return { ok: false, scale: null, edges: parsed.edges, error: parsed.error };
  const edges = parsed.edges;
  const bins = edges.slice(0, -1).map((lo, i) => ({
    lo,
    hi: edges[i + 1],
    loInc: true,
    hiInc: i === edges.length - 2,
  }));
  return {
    ok: true,
    scale: { method: 'manual', requested: bins.length, bins, dropped: [], singleton: false },
    edges,
  };
}

/** 手工边界的初始铺法：按当前数据等宽铺 4 段（共用模式按合并数据）。 */
export function initialSeedText(values: number[]): string {
  if (values.length === 0) return '';
  const min = quant(Math.min(...values));
  const max = quant(Math.max(...values));
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    return [quant(min - pad), quant(min), quant(min + pad)]
      .filter((v, i, a) => a.indexOf(v) === i)
      .join(', ');
  }
  return [0, 1, 2, 3, 4].map((i) => quant(min + ((max - min) * i) / 4)).join(', ');
}

export function fmtEdge(v: number): string {
  const q = quant(v);
  if (Number.isInteger(q)) return String(q);
  const s = q.toFixed(2);
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

export type OutsideState = 'below' | 'above';

export interface Assigned {
  month: MonthId;
  reading: Reading;
  /** 当前段色阶中的序号；越界或不可归类时为 null */
  binIndex: number | null;
  outside: OutsideState | null;
}

export function assignReadings(month: MonthId, readings: Reading[], scale: Scale): Assigned[] {
  return readings.map((reading) => {
    const monthOf = reading.monthKey ?? month;
    if (reading.state !== 'value' || reading.value === null) {
      return { month: monthOf, reading, binIndex: null, outside: null };
    }
    const index = assignIndex(scale, reading.value);
    if (index !== null) return { month: monthOf, reading, binIndex: index, outside: null };
    if (scale.method === 'manual' && scale.bins.length > 0) {
      const v = quant(reading.value);
      const lo = scale.bins[0].lo;
      const hi = scale.bins[scale.bins.length - 1].hi;
      if (v < lo) return { month: monthOf, reading, binIndex: null, outside: 'below' };
      if (v > hi) return { month: monthOf, reading, binIndex: null, outside: 'above' };
    }
    return { month: monthOf, reading, binIndex: null, outside: null };
  });
}

export function binLabel(bin: Bin): string {
  return `${fmtEdge(bin.lo)}–${fmtEdge(bin.hi)}`;
}

export function intervalText(bin: Bin): string {
  if (bin.lo === bin.hi) return `= ${fmtEdge(bin.lo)}`;
  if (bin.hiInc) return `${fmtEdge(bin.lo)} ≤ 值 ≤ ${fmtEdge(bin.hi)}`;
  return `${fmtEdge(bin.lo)} ≤ 值 < ${fmtEdge(bin.hi)}`;
}

export function explainValue(bin: Bin, value: number): string {
  const v = fmtEdge(value);
  if (bin.lo === bin.hi) return `值 ${v} 等于唯一的分界值 ${fmtEdge(bin.lo)}`;
  const loTxt = `${v} ≥ ${fmtEdge(bin.lo)}`;
  const hiTxt = bin.hiInc ? `${v} ≤ ${fmtEdge(bin.hi)}` : `${v} < ${fmtEdge(bin.hi)}`;
  return `${loTxt} 且 ${hiTxt}`;
}

export function buildScale(
  method: BinMethod,
  requested: number,
  manualText: string,
  values: number[],
): { scale: Scale | null; error?: string; edges?: number[] } {
  if (method === 'equal') return { scale: equalWidthScale(values, requested) };
  if (method === 'quantile') return { scale: quantileScale(values, requested) };
  const m = manualScale(manualText);
  return { scale: m.scale, error: m.error, edges: m.edges };
}

export function stateOf(assigned: Assigned): ReadingState | OutsideState {
  return assigned.outside ?? assigned.reading.state;
}

export type { Metric };
