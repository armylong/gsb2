import type { Book, CallNumber, Split } from './types';
import { compareCallNumber, formatCallNumber, parseCallNumber } from './callNumber';

export type BoundaryConflictKind =
  | 'parse-error'
  | 'duplicate-boundary'
  | 'order-reversed'
  | 'empty-layer';

export interface BoundaryConflict {
  kind: BoundaryConflictKind;
  message: string;
}

export interface DraftEvaluation {
  splitId: string;
  draftAt: CallNumber | null;
  rawInput: string;
  conflicts: BoundaryConflict[];
  /** 应用后要从上层挪到下层的书 */
  moveDown: Book[];
  /** 应用后要从下层挪到上层的书 */
  moveUp: Book[];
  /** 应用后每层是否为空（顶层/底层为空才提示，中间层空也算） */
  emptyLayerIds: string[];
  /** 预览用的分界序列（替换了目标分界） */
  previewSplits: Split[];
}

/**
 * 评估“移动两层之间的分界”这一未确认修改。
 * 只做预览：不改动当前已摆好的顺序。
 */
export function evaluateDraft(
  splits: Split[],
  splitId: string,
  rawInput: string,
  books: Book[],
  layerIds: string[],
  oldPlacement: Record<string, string[]>,
): DraftEvaluation {
  const targetIdx = splits.findIndex((s) => s.id === splitId);
  const target = splits[targetIdx];
  const conflicts: BoundaryConflict[] = [];

  const draftAt = parseCallNumber(rawInput);
  if (!draftAt) {
    conflicts.push({
      kind: 'parse-error',
      message: `“${rawInput}”不符合编号规则（形如 F 27 .19 /1），无法作为分界。`,
    });
  }

  const previewSplits = splits.map((s) =>
    s.id === splitId && draftAt ? { ...s, at: draftAt } : s,
  );

  // 重复分界
  if (draftAt) {
    const dup = previewSplits.find(
      (s, i) =>
        i !== targetIdx &&
        s.at.cls === draftAt.cls &&
        compareCallNumber(s.at, draftAt) === 0,
    );
    if (dup) {
      conflicts.push({
        kind: 'duplicate-boundary',
        message: `新分界 ${formatCallNumber(draftAt)} 与另一条分界（${formatCallNumber(
          dup.at,
        )}）完全相同，两层会被压成同一个边界。`,
      });
    }
    // 两头放反：分界必须沿层自上而下递增
    const prev = previewSplits[targetIdx - 1];
    const next = previewSplits[targetIdx + 1];
    if (prev && compareCallNumber(prev.at, draftAt) >= 0) {
      conflicts.push({
        kind: 'order-reversed',
        message: `分界顺序反了：上层分界 ${formatCallNumber(
          prev.at,
        )} 必须小于当前分界 ${formatCallNumber(draftAt)}。`,
      });
    }
    if (next && compareCallNumber(draftAt, next.at) >= 0) {
      conflicts.push({
        kind: 'order-reversed',
        message: `分界顺序反了：当前分界 ${formatCallNumber(
          draftAt,
        )} 必须小于下层分界 ${formatCallNumber(next.at)}。`,
      });
    }
  }

  // 预览：按“书的编号 vs 新分界”判断归属，再与当前物理位置比较
  const moveDown: Book[] = [];
  const moveUp: Book[] = [];
  const previewCount = new Map<string, number>(layerIds.map((id) => [id, 0]));

  if (draftAt) {
    const layerIndexOf = (c: CallNumber): number => {
      let idx = 0;
      for (let i = 0; i < previewSplits.length; i++) {
        if (compareCallNumber(c, previewSplits[i].at) <= 0) return idx;
        idx += 1;
      }
      return idx;
    };

    for (const book of books) {
      const newIdx = layerIndexOf(book.call);
      const newLayerId = layerIds[newIdx];
      previewCount.set(newLayerId, (previewCount.get(newLayerId) ?? 0) + 1);

      const oldLayerId =
        Object.entries(oldPlacement).find(([, ids]) => ids.includes(book.id))?.[0] ?? null;
      if (oldLayerId === null) continue;
      if (oldLayerId === target.upperLayerId && newLayerId === target.lowerLayerId) {
        moveDown.push(book);
      } else if (oldLayerId === target.lowerLayerId && newLayerId === target.upperLayerId) {
        moveUp.push(book);
      }
    }
  }

  const emptyLayerIds = draftAt
    ? layerIds.filter((id) => (previewCount.get(id) ?? 0) === 0)
    : [];
  for (const id of emptyLayerIds) {
    conflicts.push({ kind: 'empty-layer', message: `应用后 ${id} 层将没有书。` });
  }

  return {
    splitId,
    draftAt,
    rawInput,
    conflicts,
    moveDown: moveDown.sort((a, b) => compareCallNumber(a.call, b.call)),
    moveUp: moveUp.sort((a, b) => compareCallNumber(a.call, b.call)),
    emptyLayerIds,
    previewSplits,
  };
}
