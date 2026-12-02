/**
 * 宽版 / 窄版对比：逐字符比较两种规格下的坐标，
 * 把发生换行/换页的相邻字符聚成可点击的片段。
 */
import type { CompiledDoc, DiffResult, Layout, MoveSegment, PlacedCell, Pos } from './types';

function posOf(p: PlacedCell): Pos {
  return { page: p.pageIndex, line: p.lineIndex, row: p.lineInPage, col: p.col };
}

export function computeDiff(doc: CompiledDoc, wide: Layout, narrow: Layout): DiffResult {
  const segments: MoveSegment[] = [];
  const movedOffsets = new Set<number>();
  let lineChangeCount = 0;
  let pageChangeCount = 0;

  // 按原文顺序遍历码点起始偏移
  const offsets = [...doc.charLengths.keys()].sort((a, b) => a - b);

  let seg: MoveSegment | null = null;
  let prevOffset = -1;
  let prevLen = 0;

  const flushSeg = () => {
    if (seg && seg.offsets.length > 0) segments.push(seg);
    seg = null;
  };

  for (const off of offsets) {
    const len = doc.charLengths.get(off) ?? 1;
    const wp = wide.primaryByOffset.get(off);
    const np = narrow.primaryByOffset.get(off);
    // 换行符 / 回车没有点格，不参与对比
    if (!wp || !np) {
      flushSeg();
      prevOffset = off;
      prevLen = len;
      continue;
    }

    const wPos = posOf(wp);
    const nPos = posOf(np);
    const changedLine = wPos.line !== nPos.line;
    const changedPage = wPos.page !== nPos.page;

    if (changedLine) {
      lineChangeCount += 1;
      movedOffsets.add(off);
    }
    if (changedPage) pageChangeCount += 1;

    if (!changedLine) {
      flushSeg();
      prevOffset = off;
      prevLen = len;
      continue;
    }

    const contiguous = seg !== null && off === prevOffset + prevLen;
    const samePair =
      seg !== null && seg.wide.line === wPos.line && seg.narrow.line === nPos.line;

    if (contiguous && samePair && seg) {
      seg.end = off + len;
      seg.count += 1;
      seg.offsets.push(off);
      seg.text = doc.source.slice(seg.start, seg.end);
      if (changedPage) {
        // 段内若出现换页，坐标以首字符为准（片段按同一行对聚合，页必一致）
      }
    } else {
      flushSeg();
      seg = {
        id: `move-${off}`,
        start: off,
        end: off + len,
        text: doc.source.slice(off, off + len),
        wide: wPos,
        narrow: nPos,
        count: 1,
        offsets: [off],
      };
    }

    prevOffset = off;
    prevLen = len;
  }
  flushSeg();

  return { segments, movedOffsets, changedCharCount: lineChangeCount, lineChangeCount, pageChangeCount };
}

/** 把片段文本里的空格可视化，用于按钮标签 */
export function visualizeSpaces(text: string): string {
  return text.replace(/ /g, '␠').replace(/\n/g, '↵');
}

/** 坐标的简短中文描述，如「第 2 页 · 第 3 行」 */
export function describePos(p: Pos): string {
  return `第 ${p.page + 1} 页 · 第 ${p.row + 1} 行`;
}
