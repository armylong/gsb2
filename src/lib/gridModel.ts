import type { ColumnDef, RowRecord, SortState, StoredColumnConfigV3 } from './types';
import { HEADWORD_COLUMN } from './sampleData';

export interface VisibleColumn {
  def: ColumnDef;
  width: number;
  /** 在整张表内容宽度中的 x 起点 */
  offset: number;
  frozen: boolean;
}

export interface HeaderSegment {
  groupId: string;
  label: string;
  accent: string;
  /** 段落在可见列数组中的闭区间 */
  from: number;
  to: number;
  /** 同一列组被冻结边界切成两段时, 标明这是哪一段, 供表头画「续接」标识 */
  split: 'none' | 'frozen-part' | 'scroll-part';
}

export function buildVisibleColumns(
  columns: ColumnDef[],
  config: StoredColumnConfigV3,
): VisibleColumn[] {
  const defById = new Map(columns.map((c) => [c.id, c]));
  const hidden = new Set(config.hidden);
  const visibleDefs: ColumnDef[] = [];
  for (const id of config.order) {
    const def = defById.get(id);
    if (def && !hidden.has(id)) visibleDefs.push(def);
  }
  // 词条列恒在最左
  const all = [HEADWORD_COLUMN, ...visibleDefs];

  let offset = 0;
  return all.map((def, i) => {
    const width = config.widths[def.id] ?? def.defaultWidth;
    const vc: VisibleColumn = {
      def,
      width,
      offset,
      frozen: i < config.frozenCount,
    };
    offset += width;
    return vc;
  });
}

/**
 * 双层表头的上层分段。连续同组列合并为一段;
 * 段内若同时含冻结列与滚动列(按生效冻结数 effectiveFrozen 判断),
 * 拆成两段并标 split, 界面上两处分开画但同色同名。
 */
export function buildHeaderSegments(
  vis: VisibleColumn[],
  groupAccent: Map<string, { label: string; accent: string }>,
  effectiveFrozen: number,
): HeaderSegment[] {
  const segs: HeaderSegment[] = [];
  let i = 1; // 跳过词条列, 它没有组
  while (i < vis.length) {
    const groupId = vis[i].def.groupId;
    let j = i;
    while (j + 1 < vis.length && vis[j + 1].def.groupId === groupId) j++;
    const meta = groupAccent.get(groupId);
    // 在 [i,j] 内按生效冻结边界再切
    let k = i;
    while (k <= j) {
      const frozen = k < effectiveFrozen;
      let m = k;
      while (m + 1 <= j && (m + 1 < effectiveFrozen) === frozen) m++;
      const crosses = k !== i || m !== j;
      segs.push({
        groupId,
        label: meta?.label ?? groupId,
        accent: meta?.accent ?? '#888',
        from: k,
        to: m,
        split: !crosses
          ? 'none'
          : frozen
            ? 'frozen-part'
            : 'scroll-part',
      });
      k = m + 1;
    }
    i = j + 1;
  }
  return segs;
}

/* ---------------- 筛选 / 排序 ---------------- */

export function applyView(
  rows: RowRecord[],
  category: string,
  sort: SortState | null,
): RowRecord[] {
  let out = rows;
  if (category !== '全部') out = rows.filter((r) => r.category === category);
  if (sort) {
    const dir = sort.direction === 'asc' ? 1 : -1;
    out = [...out].sort((a, b) => {
      const va = sort.columnId === 'headword' ? a.headword : (a.cells[sort.columnId] ?? '');
      const vb = sort.columnId === 'headword' ? b.headword : (b.cells[sort.columnId] ?? '');
      return va.localeCompare(vb, 'zh-Hans-CN') * dir;
    });
  }
  return out;
}

/* ---------------- 矩形选择与复制 ---------------- */

export interface CellAddr {
  rowIndex: number;
  colIndex: number;
}

export function normalizeRect(a: CellAddr, b: CellAddr) {
  return {
    r0: Math.min(a.rowIndex, b.rowIndex),
    r1: Math.max(a.rowIndex, b.rowIndex),
    c0: Math.min(a.colIndex, b.colIndex),
    c1: Math.max(a.colIndex, b.colIndex),
  };
}

export function inRect(addr: CellAddr, rect: ReturnType<typeof normalizeRect>) {
  return (
    addr.rowIndex >= rect.r0 &&
    addr.rowIndex <= rect.r1 &&
    addr.colIndex >= rect.c0 &&
    addr.colIndex <= rect.c1
  );
}

/** 复制为 TSV; 可见列数组本身已不含隐藏列, 所以隐藏列天然不会进复制结果 */
export function rectToTsv(
  rows: RowRecord[],
  vis: VisibleColumn[],
  rect: ReturnType<typeof normalizeRect>,
): string {
  const lines: string[] = [];
  for (let r = rect.r0; r <= rect.r1; r++) {
    const row = rows[r];
    const vals: string[] = [];
    for (let c = rect.c0; c <= rect.c1; c++) {
      const col = vis[c];
      const v = col.def.id === 'headword' ? row.headword : (row.cells[col.def.id] ?? '');
      // TSV 安全: 制表符/换行/引号转义
      vals.push(/[\t\n"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    }
    lines.push(vals.join('\t'));
  }
  return lines.join('\n');
}

/* ---------------- 横向滚动: 露出目标单元格 ---------------- */

/**
 * 给定目标列与当前滚动状态, 返回应有的 scrollLeft。
 * 冻结列不参与滚动; 目标在冻结区内时维持现状。
 */
export function scrollToColumn(
  vis: VisibleColumn[],
  colIndex: number,
  scrollLeft: number,
  viewportWidth: number,
  frozenWidth: number,
): number {
  const col = vis[colIndex];
  if (!col || col.frozen) return scrollLeft;
  const viewLeft = scrollLeft;
  const viewRight = scrollLeft + viewportWidth - frozenWidth;
  const cellLeft = col.offset - frozenWidth;
  const cellRight = cellLeft + col.width;
  if (cellLeft < viewLeft) return Math.max(0, cellLeft - 4);
  if (cellRight > viewRight) return cellRight - (viewportWidth - frozenWidth) + 4;
  return scrollLeft;
}
