import type { Book, CallNumber, PartialCallNumber, ShelfSample } from './types';
import {
  callKey,
  compareCallNumber,
  firstDifferingSegment,
  formatCallNumber,
  layerIndexFor,
  partialMatches,
  sameCallNumber,
} from './callNumber';

export interface GapInfo {
  layerId: string;
  layerName: string;
  /** 夹口：左侧书（可能为空，表示贴层首） */
  leftBook: Book | null;
  /** 夹口：右侧书（可能为空，表示贴层尾） */
  rightBook: Book | null;
}

export interface FullLocateResult {
  kind: 'full';
  call: CallNumber;
  layerId: string;
  layerName: string;
  gap: GapInfo;
  /** 与左邻第一个不同的段（无左邻或左邻同号时为 null） */
  firstSegmentLeft: ReturnType<typeof firstDifferingSegment>;
  /** 与右邻第一个不同的段 */
  firstSegmentRight: ReturnType<typeof firstDifferingSegment>;
  /** 架上与该标签完整号码相同的书 */
  exactCopies: Book[];
  /** 同前缀（忽略册号）的书，用于解释缺册号 vs /1 */
  samePrefixCopies: Book[];
}

export interface CandidateGroup {
  call: CallNumber;
  layerId: string;
  layerName: string;
  books: Book[];
  gap: GapInfo;
}

export interface PartialLocateResult {
  kind: 'partial';
  partial: PartialCallNumber;
  matchedBooks: Book[];
  groups: CandidateGroup[];
  rangeFrom: Book | null;
  rangeTo: Book | null;
}

export type LocateResult = FullLocateResult | PartialLocateResult;

/** 当前规则下，每层“应该呈现”的基准顺序（与物理摆放无关，物理错误交给走查） */
export function canonicalLayers(sample: ShelfSample, splits = sample.splits): Book[][] {
  const layers: Book[][] = sample.layers.map(() => []);
  for (const b of sample.books) {
    const idx = layerIndexFor(b.call, splits);
    layers[idx].push(b);
  }
  for (const arr of layers) arr.sort((a, b) => compareCallNumber(a.call, b.call));
  return layers;
}

function gapInLayer(layer: Book[], layerId: string, layerName: string, call: CallNumber): GapInfo {
  let idx = layer.findIndex((b) => compareCallNumber(call, b.call) < 0);
  if (idx === -1) idx = layer.length;
  return {
    layerId,
    layerName,
    leftBook: idx > 0 ? layer[idx - 1] : null,
    rightBook: idx < layer.length ? layer[idx] : null,
  };
}

export function locateFull(sample: ShelfSample, call: CallNumber): FullLocateResult {
  const canonical = canonicalLayers(sample);
  const li = layerIndexFor(call, sample.splits);
  const layer = canonical[li];
  const layerMeta = sample.layers[li];
  const gap = gapInLayer(layer, layerMeta.id, layerMeta.name, call);

  const firstSegmentLeft = gap.leftBook
    ? firstDifferingSegment(call, gap.leftBook.call)
    : null;
  const firstSegmentRight = gap.rightBook
    ? firstDifferingSegment(call, gap.rightBook.call)
    : null;

  const exactCopies = sample.books.filter((b) => sameCallNumber(b.call, call));
  const samePrefixCopies = sample.books.filter(
    (b) =>
      b.call.cls === call.cls &&
      b.call.area === call.area &&
      b.call.subs.length === call.subs.length &&
      b.call.subs.every((n, i) => n === call.subs[i]),
  );

  return {
    kind: 'full',
    call,
    layerId: layerMeta.id,
    layerName: layerMeta.name,
    gap,
    firstSegmentLeft,
    firstSegmentRight,
    exactCopies,
    samePrefixCopies,
  };
}

export function locatePartial(sample: ShelfSample, partial: PartialCallNumber): PartialLocateResult {
  const canonical = canonicalLayers(sample);
  const matched = sample.books
    .filter((b) => partialMatches(partial, b.call))
    .sort((a, b) => compareCallNumber(a.call, b.call));

  const groupMap = new Map<string, Book[]>();
  for (const b of matched) {
    const k = callKey(b.call);
    const arr = groupMap.get(k);
    if (arr) arr.push(b);
    else groupMap.set(k, [b]);
  }

  const groups: CandidateGroup[] = [];
  for (const books of groupMap.values()) {
    const call = books[0].call;
    const li = layerIndexFor(call, sample.splits);
    const meta = sample.layers[li];
    groups.push({
      call,
      layerId: meta.id,
      layerName: meta.name,
      books,
      gap: gapInLayer(canonical[li], meta.id, meta.name, call),
    });
  }

  return {
    kind: 'partial',
    partial,
    matchedBooks: matched,
    groups,
    rangeFrom: matched[0] ?? null,
    rangeTo: matched[matched.length - 1] ?? null,
  };
}

export function formatGap(gap: GapInfo): string {
  const l = gap.leftBook ? formatCallNumber(gap.leftBook.call) : '层首';
  const r = gap.rightBook ? formatCallNumber(gap.rightBook.call) : '层尾';
  return `${l} 与 ${r} 之间`;
}
