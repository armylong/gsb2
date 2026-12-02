/**
 * 排版引擎：CompiledDoc + Spec -> Layout（行 / 页 / 每个点格的坐标）。
 *
 * 换行策略（对应需求 2）：
 *  - 以「词」（不含空格的连续原文段）为单位贪心放置，优先在词间空格处换行；
 *  - 词整体放不下时，先换到下一行再放；
 *  - 词本身超过一行容量时，按不可拆簇（提示点+被修饰字符）在行间断开；
 *  - 空格也是一个占格点格：行满后溢出的空格落到下一行行首，保证每个点格
 *    都有唯一坐标、原文对应关系完整；
 *  - 显式 \n 产生硬换行（连续 \n 产生空行）；
 *  - 每 linesPerPage 行组成一页，页码与页内行号在此确定。
 */
import type {
  CompiledDoc,
  Layout,
  LayoutLine,
  LayoutPage,
  LineBreakKind,
  PlacedCell,
  Spec,
} from './types';
import type { BrailleCell, CompiledWord } from './types';

export const MIN_COLS = 6;
export const MAX_COLS = 40;
export const MIN_LINES_PER_PAGE = 1;
export const MAX_LINES_PER_PAGE = 24;

export function clampSpec(spec: Partial<Spec> | undefined): Spec {
  const cols = Math.round(spec?.cols ?? 32);
  const linesPerPage = Math.round(spec?.linesPerPage ?? 12);
  return {
    cols: Math.min(MAX_COLS, Math.max(MIN_COLS, cols)),
    linesPerPage: Math.min(MAX_LINES_PER_PAGE, Math.max(MIN_LINES_PER_PAGE, linesPerPage)),
  };
}

interface RawLine {
  cells: BrailleCell[];
  kind: LineBreakKind;
  splitBefore: boolean;
  splitAfter: boolean;
}

export function layoutDocument(doc: CompiledDoc, rawSpec: Spec): Layout {
  const spec = clampSpec(rawSpec);
  const { cols, linesPerPage } = spec;

  // 去掉文末多余的硬换行（最后一个 \n 不产生空白尾行）
  const blocks = [...doc.blocks];
  while (blocks.length > 0 && blocks[blocks.length - 1].type === 'hardbreak') {
    blocks.pop();
  }

  const rawLines: RawLine[] = [];
  let line: BrailleCell[] = [];
  let lineSplitBefore = false;

  const closeLine = (kind: LineBreakKind, splitAfter = false): void => {
    rawLines.push({ cells: line, kind, splitBefore: lineSplitBefore, splitAfter });
    line = [];
    lineSplitBefore = false;
  };

  /** 把一个词按簇放进当前行；放不下且当前行非空时先在词间断行；长词按簇拆分 */
  const placeWord = (word: CompiledWord): void => {
    const total = word.cells.length;
    if (line.length + total <= cols) {
      line.push(...word.cells);
      return;
    }
    if (line.length > 0) {
      // 优先在词组之间换行：整词移到下一行
      closeLine('word');
    }
    // 当前行为空；逐簇填充，簇不可拆
    for (const cluster of word.clusters) {
      if (line.length + cluster.length > cols) {
        // 本行在长词中间填满，断开；下一行是该词的续行
        closeLine('split', true);
        lineSplitBefore = true;
      }
      // 防御：单个簇比整行还宽（当前数据中最大簇为 2 格，cols>=6，不会发生）
      if (cluster.length > cols) {
        for (const c of cluster) line.push(c);
        closeLine('split', true);
        lineSplitBefore = true;
        continue;
      }
      line.push(...cluster);
    }
  };

  for (const block of blocks) {
    if (block.type === 'hardbreak') {
      if (line.length > 0) {
        closeLine('hard');
      } else {
        // 连续换行 / 段间空行：保留一个空行
        rawLines.push({ cells: [], kind: 'hard', splitBefore: false, splitAfter: false });
      }
      continue;
    }
    if (block.type === 'space') {
      if (line.length < cols) {
        line.push(block.cell);
      } else {
        // 行已满：本行结束，空格作为下一行第一个格位
        closeLine('full');
        line.push(block.cell);
      }
      continue;
    }
    placeWord(block.word);
  }

  if (line.length > 0) {
    closeLine('end');
  } else if (rawLines.length === 0) {
    // 空原文：给一个空行，避免空白页
    rawLines.push({ cells: [], kind: 'end', splitBefore: false, splitAfter: false });
  }

  // 分配行号 / 页号 / 列号
  const lines: LayoutLine[] = rawLines.map((rl, idx) => {
    const pageIndex = Math.floor(idx / linesPerPage);
    const lineInPage = idx % linesPerPage;
    const placed: PlacedCell[] = rl.cells.map((cell, col) => ({
      cell,
      lineIndex: idx,
      col,
      pageIndex,
      lineInPage,
    }));
    return {
      index: idx,
      pageIndex,
      lineInPage,
      cells: placed,
      breakKind: rl.kind,
      splitBefore: rl.splitBefore,
      splitAfter: rl.splitAfter,
    };
  });

  const pages: LayoutPage[] = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push({ index: pages.length, lines: lines.slice(i, i + linesPerPage) });
  }

  const placements = new Map<string, PlacedCell>();
  const primaryByOffset = new Map<number, PlacedCell>();
  let totalCells = 0;
  for (const l of lines) {
    for (const p of l.cells) {
      placements.set(p.cell.id, p);
      totalCells += 1;
      if (!p.cell.added) primaryByOffset.set(p.cell.sourceStart, p);
    }
  }

  // 检测「连续数字末位刚好撞到行尾」
  const edgeHits = [];
  for (const run of doc.digitRuns) {
    const last = placements.get(run.lastDigitCellId);
    if (last && last.col === cols - 1) {
      edgeHits.push({
        runStart: run.start,
        runEnd: run.end,
        digits: run.digits,
        pageIndex: last.pageIndex,
        lineIndex: last.lineIndex,
        lineInPage: last.lineInPage,
        col: last.col,
      });
    }
  }

  return {
    spec,
    lines,
    pages,
    placements,
    primaryByOffset,
    edgeHits,
    totalCells,
    totalPages: pages.length,
  };
}

/** 取一个原文区间 [start,end) 覆盖到的所有放置点格（含区间内字符的提示点） */
export function cellsForRange(layout: Layout, start: number, end: number): PlacedCell[] {
  const out: PlacedCell[] = [];
  for (const p of layout.placements.values()) {
    const c = p.cell;
    if (c.sourceStart < end && c.sourceEnd > start) out.push(p);
  }
  out.sort((a, b) => a.lineIndex - b.lineIndex || a.col - b.col);
  return out;
}

/** 折叠选区（光标）时，取光标右侧字符的主点格；没有则取左侧 */
export function cellAtOffset(layout: Layout, offset: number): PlacedCell | null {
  const right = layout.primaryByOffset.get(offset);
  if (right) return right;
  let best: PlacedCell | null = null;
  for (const [off, p] of layout.primaryByOffset) {
    if (off <= offset && (!best || off < best.cell.sourceStart)) best = p;
  }
  return best;
}
