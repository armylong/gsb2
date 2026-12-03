import type { Align, ProofData, SegmentKey, Segment } from './types';
import { SEGMENT_KEYS, SEGMENT_LABEL } from './types';
import { countChars, isSegmentEmpty, splitLines } from './layout';

/** 逐字符 LCS diff：等长公共部分标记 equal，其余标记新增/删除 */
export type CharOp = 'equal' | 'added' | 'removed';

export interface CharDiffPart {
  op: CharOp;
  text: string;
}

/**
 * 基于最长公共子序列的逐字 diff。
 * 输入是两个字符串（保留换行符），输出可直接渲染的分段。
 */
export function diffChars(a: string, b: string): CharDiffPart[] {
  const sa = Array.from(a);
  const sb = Array.from(b);
  const m = sa.length;
  const n = sb.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = sa[i] === sb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const parts: CharDiffPart[] = [];
  const push = (op: CharOp, ch: string) => {
    const last = parts[parts.length - 1];
    if (last && last.op === op) last.text += ch;
    else parts.push({ op, text: ch });
  };
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (sa[i] === sb[j]) {
      push('equal', sa[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('removed', sa[i]);
      i++;
    } else {
      push('added', sb[j]);
      j++;
    }
  }
  while (i < m) push('removed', sa[i++]);
  while (j < n) push('added', sb[j++]);
  return parts;
}

export interface SegmentDiff {
  key: SegmentKey;
  label: string;
  /** 旧版该段是否缺失 */
  missingInOld: boolean;
  /** 当前稿该段是否为空 */
  emptyInCurrent: boolean;
  textChanged: boolean;
  alignChanged: boolean;
  lineCountChanged: boolean;
  oldAlign: Align;
  newAlign: Align;
  oldLineCount: number;
  newLineCount: number;
  parts: CharDiffPart[];
}

function diffSegment(key: SegmentKey, oldSeg: Segment, newSeg: Segment): SegmentDiff {
  const parts = diffChars(oldSeg.text, newSeg.text);
  const oldLines = splitLines(oldSeg.text);
  const newLines = splitLines(newSeg.text);
  return {
    key,
    label: SEGMENT_LABEL[key],
    missingInOld: isSegmentEmpty(oldSeg.text),
    emptyInCurrent: isSegmentEmpty(newSeg.text),
    textChanged: oldSeg.text !== newSeg.text,
    alignChanged: oldSeg.align !== newSeg.align,
    lineCountChanged: oldLines.length !== newLines.length,
    oldAlign: oldSeg.align,
    newAlign: newSeg.align,
    oldLineCount: oldLines.length,
    newLineCount: newLines.length,
    parts,
  };
}

export interface ProofDiff {
  segments: Record<SegmentKey, SegmentDiff>;
  /** 至少有一处变化 */
  hasChanges: boolean;
  changedKeys: SegmentKey[];
}

export function diffProofs(oldProof: ProofData, newProof: ProofData): ProofDiff {
  const segments = Object.fromEntries(
    SEGMENT_KEYS.map((key) => [key, diffSegment(key, oldProof[key], newProof[key])]),
  ) as Record<SegmentKey, SegmentDiff>;
  const changedKeys = SEGMENT_KEYS.filter(
    (key) => segments[key].textChanged || segments[key].alignChanged,
  );
  return { segments, hasChanges: changedKeys.length > 0, changedKeys };
}

export function proofCharCount(proof: ProofData): number {
  return SEGMENT_KEYS.reduce((sum, key) => sum + countChars(proof[key].text), 0);
}
