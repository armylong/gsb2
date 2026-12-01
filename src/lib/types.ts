/** 列分组(双层表头的上层) */
export interface ColumnGroupDef {
  id: string;
  label: string;
  /** 与列组绑定的强调色, 冻结区与滚动区分开绘制时靠它表明同属一组 */
  accent: string;
}

/** 列定义(双层表头的下层 = 实际出处列) */
export interface ColumnDef {
  id: string;
  groupId: string;
  label: string;
  shortLabel: string;
  defaultWidth: number;
  minWidth: number;
}

/** 一行校勘记录。headword 是始终冻结的词条列 */
export interface RowRecord {
  id: string;
  /** 序号, 排序/筛选后仍可凭它找回原来的位置 */
  seq: number;
  headword: string;
  /** 词条类别, 供筛选 */
  category: string;
  cells: Record<string, string>;
}

/** 持久化到 localStorage 的列配置(schema v3) */
export interface StoredColumnConfigV3 {
  schemaVersion: 3;
  order: string[];
  hidden: string[];
  widths: Record<string, number>;
  frozenCount: number;
}

/** 历史格式(schema v2), 用于验证旧配置可被读取迁移 */
export interface StoredColumnConfigV2 {
  version: 2;
  columns: { id: string; w: number; hide?: boolean }[];
  pin: number;
}

export type StoredColumnConfig = StoredColumnConfigV3 | StoredColumnConfigV2;

export interface SortState {
  columnId: string;
  direction: 'asc' | 'desc';
}

export interface FocusPosition {
  rowId: string;
  columnId: string;
}

export interface FocusNotice {
  kind: 'kept' | 'fallback' | 'reset';
  message: string;
  timestamp: number;
}
