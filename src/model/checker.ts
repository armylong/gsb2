import type { Book, ShelfSample } from './types';
import { compareCallNumber, layerIndexFor } from './callNumber';
import { canonicalLayers } from './locate';

export interface CrossLayerIssue {
  type: 'cross-layer';
  book: Book;
  actualLayerId: string;
  actualLayerName: string;
  expectedLayerId: string;
  expectedLayerName: string;
}

export interface InLayerIssue {
  type: 'in-layer';
  layerId: string;
  layerName: string;
  /** 物理上靠左但编号反而更大的那本 */
  left: Book;
  /** 物理上靠右但编号反而更小的那本 */
  right: Book;
}

export type Issue = CrossLayerIssue | InLayerIssue;

/** 按当前分界规则逐项找出跨层与层内错位 */
export function runCheck(sample: ShelfSample): Issue[] {
  const issues: Issue[] = [];
  const canonical = canonicalLayers(sample);
  const rank = new Map<string, { layer: number; order: number }>();
  canonical.forEach((arr, li) => {
    arr.forEach((b, oi) => rank.set(b.id, { layer: li, order: oi }));
  });

  // 1) 跨层
  for (const layer of sample.layers) {
    for (const id of sample.placement[layer.id] ?? []) {
      const book = sample.books.find((b) => b.id === id);
      if (!book) continue;
      const expected = layerIndexFor(book.call, sample.splits);
      if (sample.layers[expected].id !== layer.id) {
        issues.push({
          type: 'cross-layer',
          book,
          actualLayerId: layer.id,
          actualLayerName: layer.name,
          expectedLayerId: sample.layers[expected].id,
          expectedLayerName: sample.layers[expected].name,
        });
      }
    }
  }

  // 2) 层内倒置：只比较“本层归属正确”的书，跨层的书不参与
  for (const layer of sample.layers) {
    const ids = (sample.placement[layer.id] ?? []).filter((id) => {
      const book = sample.books.find((b) => b.id === id);
      return book && rank.get(id)?.layer === sample.layers.findIndex((l) => l.id === layer.id);
    });
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = sample.books.find((b) => b.id === ids[i])!;
        const b = sample.books.find((x) => x.id === ids[j])!;
        if (compareCallNumber(a.call, b.call) > 0) {
          issues.push({
            type: 'in-layer',
            layerId: layer.id,
            layerName: layer.name,
            left: a,
            right: b,
          });
        }
      }
    }
  }

  return issues;
}

/** 把一本书移到它在基准层中的正确夹口（单个修正） */
export function moveBookToCanonical(
  placement: Record<string, string[]>,
  sample: ShelfSample,
  bookId: string,
): Record<string, string[]> {
  const next = clonePlacement(placement);
  for (const layerId of Object.keys(next)) {
    next[layerId] = next[layerId].filter((id) => id !== bookId);
  }
  const book = sample.books.find((b) => b.id === bookId);
  if (!book) return next;
  const targetLayerIdx = layerIndexFor(book.call, sample.splits);
  const targetId = sample.layers[targetLayerIdx].id;
  const target = next[targetId];

  let insertAt = target.findIndex((id) => {
    const other = sample.books.find((b) => b.id === id);
    return other ? compareCallNumber(book.call, other.call) < 0 : false;
  });
  if (insertAt === -1) insertAt = target.length;
  target.splice(insertAt, 0, bookId);
  return next;
}

/** 交换同层两本书（修一个层内倒置，作为一批） */
export function swapBooks(
  placement: Record<string, string[]>,
  layerId: string,
  aId: string,
  bId: string,
): Record<string, string[]> {
  const next = clonePlacement(placement);
  const arr = next[layerId];
  const ai = arr.indexOf(aId);
  const bi = arr.indexOf(bId);
  if (ai === -1 || bi === -1) return next;
  [arr[ai], arr[bi]] = [arr[bi], arr[ai]];
  return next;
}

export function clonePlacement(placement: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(placement)) out[k] = [...v];
  return out;
}
