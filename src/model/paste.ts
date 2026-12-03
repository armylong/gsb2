import { simplifyBlock } from './clipboard';
import {
  assertTiled,
  cellsTouchedByRect,
  cloneGrid,
  emptyCell,
  intersection,
  nextCellId,
  sameRect,
} from './gridOps';
import type {
  Block,
  BlockSummaryItem,
  Cell,
  ClipboardPayload,
  Conflict,
  Coord,
  Grid,
  MoveCandidate,
  PastePlan,
  PasteRequest,
  Rect,
} from './types';

function regionAt(start: Coord, block: Block): Rect {
  return { r: start.r, c: start.c, rows: block.rows, cols: block.cols };
}

function findConflicts(grid: Grid, region: Rect): Conflict[] {
  const conflicts: Conflict[] = [];
  for (const cell of grid.cells) {
    const box = intersection(region, cell);
    if (!box) continue;
    if (!sameRect(box, cell)) {
      conflicts.push({ cell, intersection: box, keepFragment: null });
    }
  }
  return conflicts.sort((a, b) => a.cell.r - b.cell.r || a.cell.c - b.cell.c);
}

/**
 * 把合并块减去粘贴区域后的剩余部分拆成不重叠的矩形。
 * 顺序固定为 上 / 下 / 左 / 右，便于找一个“保留原文字”的主碎片。
 */
export function splitRemainder(cell: Cell, cut: Rect): Rect[] {
  const topEnd = cut.r;
  const bottomStart = cut.r + cut.rows;
  const leftEnd = cut.c;
  const rightStart = cut.c + cut.cols;
  const parts: Rect[] = [];
  if (cell.r < topEnd) {
    parts.push({
      r: cell.r,
      c: cell.c,
      rows: topEnd - cell.r,
      cols: cell.cols,
    });
  }
  if (bottomStart < cell.r + cell.rows) {
    parts.push({
      r: bottomStart,
      c: cell.c,
      rows: cell.r + cell.rows - bottomStart,
      cols: cell.cols,
    });
  }
  if (cell.c < leftEnd) {
    parts.push({
      r: cut.r,
      c: cell.c,
      rows: cut.rows,
      cols: leftEnd - cell.c,
    });
  }
  if (rightStart < cell.c + cell.cols) {
    parts.push({
      r: cut.r,
      c: rightStart,
      rows: cut.rows,
      cols: cell.c + cell.cols - rightStart,
    });
  }
  return parts;
}

/** 主碎片 = 阅读顺序最靠前的剩余部分，文字和数值 0 都落在它身上。 */
function pickPrimaryFragment(parts: Rect[]): Rect {
  return parts.reduce((best, part) => {
    if (part.r < best.r) return part;
    if (part.r === best.r && part.c < best.c) return part;
    return best;
  });
}

function findMoveCandidates(grid: Grid, block: Block, start: Coord): MoveCandidate[] {
  const candidates: MoveCandidate[] = [];
  for (let r = 0; r <= grid.rows; r += 1) {
    for (let c = 0; c <= grid.cols; c += 1) {
      if (r === start.r && c === start.c) continue;
      const region = regionAt({ r, c }, block);
      if (findConflicts(grid, region).length > 0) continue;
      const grows = region.r + region.rows > grid.rows || region.c + region.cols > grid.cols;
      candidates.push({
        anchor: { r, c },
        dr: r - start.r,
        dc: c - start.c,
        note: describeMove(start, { r, c }, grows),
      });
    }
  }
  // 先尽量不扩表，再按位移距离、行优先排序；行优先贴近“换一行再看”的直觉。
  const scored = candidates.map((candidate) => {
    const grows = candidate.anchor.r + block.rows > grid.rows || candidate.anchor.c + block.cols > grid.cols;
    return {
      candidate,
      score: (grows ? 1000 : 0) + Math.abs(candidate.dr) * 10 + Math.abs(candidate.dc),
    };
  });
  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.candidate.anchor.r - b.candidate.anchor.r ||
      a.candidate.anchor.c - b.candidate.anchor.c,
  );
  return scored.slice(0, 6).map((entry) => entry.candidate);
}

function describeMove(from: Coord, to: Coord, grows: boolean): string {
  const pieces: string[] = [];
  if (to.r !== from.r) pieces.push(`${to.r > from.r ? '下' : '上'}移 ${Math.abs(to.r - from.r)} 行`);
  if (to.c !== from.c) pieces.push(`${to.c > from.c ? '右' : '左'}移 ${Math.abs(to.c - from.c)} 列`);
  if (pieces.length === 0) pieces.push('不移动');
  pieces.push(`到 (${to.r},${to.c})`);
  if (grows) pieces.push('会扩表');
  return pieces.join('，');
}

function buildBlockSummary(block: Block): BlockSummaryItem[] {
  return block.cells
    .slice()
    .sort((a, b) => a.r - b.r || a.c - b.c)
    .map((cell) => ({
      r: cell.r,
      c: cell.c,
      rows: cell.rows,
      cols: cell.cols,
      text: cell.text,
      value: cell.value,
    }));
}

function describeCell(cell: Cell): string {
  const size = cell.rows > 1 || cell.cols > 1 ? ` ${cell.rows}×${cell.cols} 合并块` : '';
  return `『${cell.text !== '' ? cell.text : cell.value === null ? '空' : String(cell.value)}』${size}`;
}

function countOverwritten(grid: Grid, region: Rect): number {
  return cellsTouchedByRect(grid, region).filter((cell) => {
    const box = intersection(region, cell);
    return box && sameRect(box, cell);
  }).length;
}

/**
 * 生成“预览 = 提交结果”的粘贴计划：resultingGrid 就是真正会落下的表格。
 * 预览不修改传入的 grid。
 */
export function buildPastePlan(grid: Grid, payload: ClipboardPayload, request: PasteRequest): PastePlan {
  const originalBlock = payload.block;
  const simplified = request.simplify ? simplifyBlock(originalBlock) : { block: originalBlock, flattened: 0 };
  const block = simplified.block;
  const requestedRegion = regionAt(request.start, block);
  const initialConflicts = findConflicts(grid, requestedRegion);
  const candidateIndex = request.candidateIndex ?? 0;
  const candidates = initialConflicts.length > 0 ? findMoveCandidates(grid, block, request.start) : [];

  const notes: string[] = [];
  let mode = request.mode;
  let anchor = request.start;
  let error: string | null = null;

  if (initialConflicts.length > 0) {
    for (const conflict of initialConflicts) {
      notes.push(
        `请求起点 (${request.start.r},${request.start.c}) 会切到${describeCell(conflict.cell)}，` +
          `只覆盖它的一部分（${conflict.intersection.rows}×${conflict.intersection.cols}）。`,
      );
    }
    if (mode === 'move') {
      if (candidates.length === 0) {
        error = '这张表里找不到能不切开合并块的起点，请改用“拆开目标块”。';
      } else {
        const selected = candidates[Math.max(0, Math.min(candidates.length - 1, candidateIndex))];
        anchor = selected.anchor;
        notes.push(`已${selected.note}，完整避开合并块。`);
      }
    } else {
      notes.push(
        `拆开模式：${initialConflicts.length} 个合并块会被切开，剩余碎片保留原文与数值（包括 0）。`,
      );
    }
  } else {
    notes.push(
      payload.kind === 'block'
        ? '起点上的合并结构完整，不需要移动或拆开。'
        : '纯文本按行/列展开，起点上不需要处理合并块。',
    );
  }

  const actualRegion = regionAt(anchor, block);
  // conflicts 始终指向“用户请求的起点”上被切到的合并块，界面据此标红；
  // 移动模式下实际落点已经避开它们，拆分模式下它们被真正切开。
  const conflicts = initialConflicts;

  const growth = {
    rows: Math.max(0, actualRegion.r + actualRegion.rows - grid.rows),
    cols: Math.max(0, actualRegion.c + actualRegion.cols - grid.cols),
  };
  if (growth.rows > 0 || growth.cols > 0) {
    notes.push(
      `表尾空间不足：将从 ${grid.rows}×${grid.cols} 扩到 ${grid.rows + growth.rows}×${grid.cols + growth.cols}（+${growth.rows} 行 +${growth.cols} 列）。`,
    );
  }
  if (request.simplify && simplified.flattened > 0) {
    notes.push(`格式已简化：${simplified.flattened} 个合并块摊平为 1×1，文字与数值全部保留。`);
  }
  if (actualRegion.rows * actualRegion.cols === 0) {
    error = '剪贴板内容为空，没有可粘贴的格子。';
  }

  const overwrittenCount = countOverwritten(grid, actualRegion);
  const blockSummary = buildBlockSummary(block);

  let resultingGrid: Grid | null = null;
  let fragments: Cell[] = [];
  let splitCount = 0;

  if (error === null) {
    const applied = applyPaste(grid, block, actualRegion, mode);
    resultingGrid = applied.grid;
    fragments = applied.fragments;
    splitCount = applied.splitCount;
    if (splitCount > 0) {
      notes.push(`拆开完成：原合并块被切成 ${fragments.length} 个碎片，主碎片保留原文字和原数值。`);
    }
    if (overwrittenCount > 0) {
      notes.push(`覆盖 ${overwrittenCount} 个原有格子（含被替换的文字/数值）。`);
    }
  }

  return {
    ok: error === null,
    error,
    mode,
    simplify: request.simplify,
    requested: request.start,
    requestedRegion,
    anchor,
    moved: { dr: anchor.r - request.start.r, dc: anchor.c - request.start.c },
    candidates,
    region: actualRegion,
    growth,
    conflicts,
    fragments,
    splitCount,
    overwrittenCount,
    block,
    blockSummary,
    resultingGrid,
    rowsBefore: grid.rows,
    colsBefore: grid.cols,
    notes,
  };
}

interface ApplyResult {
  grid: Grid;
  fragments: Cell[];
  splitCount: number;
}

/**
 * 真正落表的实现：先拆开/移除目标块，再铺上粘贴块，最后补洞并扩表。
 * 切开的原合并块，其文字与数值（0 也算有效值）落在主碎片上。
 */
function applyPaste(grid: Grid, block: Block, region: Rect, mode: 'move' | 'split'): ApplyResult {
  const removed = new Set<string>();
  const extra: Cell[] = [];
  const fragments: Cell[] = [];
  let splitCount = 0;

  if (mode === 'split') {
    for (const cell of grid.cells) {
      const cut = intersection(region, cell);
      if (!cut || sameRect(cut, cell)) continue;
      removed.add(cell.id);
      const parts = splitRemainder(cell, cut);
      const primary = pickPrimaryFragment(parts);
      for (const part of parts) {
        const isPrimary = sameRect(part, primary);
        // 文字与 value === 0 必须原样留在主碎片上，不能被“空值”判断吞掉。
        const fragment: Cell = {
          id: nextCellId('frag'),
          r: part.r,
          c: part.c,
          rows: part.rows,
          cols: part.cols,
          text: isPrimary ? cell.text : '',
          value: isPrimary ? cell.value : null,
        };
        extra.push(fragment);
        fragments.push(fragment);
      }
      splitCount += 1;
    }
  }

  const kept = grid.cells.filter((cell) => {
    if (removed.has(cell.id)) return false;
    // 完全落在粘贴区内的原有格子被覆盖；与粘贴区相交但没被切开的块在
    // move 模式下不可能出现（否则就是冲突），这里保守地一并保留。
    return !isFullyInside(region, cell);
  });

  const newRows = Math.max(grid.rows, region.r + region.rows);
  const newCols = Math.max(grid.cols, region.c + region.cols);

  const pasted: Cell[] = block.cells.map((cell) => ({
    id: nextCellId('paste'),
    r: region.r + cell.r,
    c: region.c + cell.c,
    rows: cell.rows,
    cols: cell.cols,
    text: cell.text,
    value: cell.value,
  }));

  let cells = [...kept, ...extra, ...pasted];
  cells = fillHoles(cells, newRows, newCols);
  const next: Grid = { rows: newRows, cols: newCols, cells };
  assertTiled(next, 'pasted grid');
  return { grid: next, fragments, splitCount };
}

function isFullyInside(region: Rect, cell: Cell): boolean {
  return (
    cell.r >= region.r &&
    cell.c >= region.c &&
    cell.r + cell.rows <= region.r + region.rows &&
    cell.c + cell.cols <= region.c + region.cols
  );
}

/** 扩表后，用 1×1 空格补满所有还没被覆盖的位置。 */
function fillHoles(cells: Cell[], rows: number, cols: number): Cell[] {
  const filled = cells.slice();
  const covered = new Set<string>();
  for (const cell of filled) {
    for (let r = cell.r; r < cell.r + cell.rows; r += 1) {
      for (let c = cell.c; c < cell.c + cell.cols; c += 1) covered.add(`${r}:${c}`);
    }
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      if (!covered.has(`${r}:${c}`)) {
        const cell = emptyCell(r, c, 'gap');
        filled.push(cell);
        for (let rr = r; rr < r + cell.rows; rr += 1) {
          for (let cc = c; cc < c + cell.cols; cc += 1) covered.add(`${rr}:${cc}`);
        }
      }
    }
  }
  return filled;
}

/** 提交时直接取预览结果，杜绝“预览与实际不一致”。 */
export function commitPastePlan(plan: PastePlan): Grid {
  if (!plan.ok || !plan.resultingGrid) throw new Error(plan.error ?? '粘贴计划不可用');
  return cloneGrid(plan.resultingGrid);
}
