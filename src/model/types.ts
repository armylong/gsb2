export interface Coord {
  r: number;
  c: number;
}

export interface Rect extends Coord {
  rows: number;
  cols: number;
}

/** 一个单元格占用的矩形区域。grid 中所有单元格必须无缝铺满 rows×cols。 */
export interface Cell extends Rect {
  id: string;
  /** 合并块的文字；拆分/合并时逐字保留。 */
  text: string;
  /** 数值，null 表示“没有值”。注意 0 是合法值，判断时必须用 === null。 */
  value: number | null;
}

export interface Grid {
  rows: number;
  cols: number;
  cells: Cell[];
}

/** 从一张表复制出来的块，保留块内的合并结构。 */
export interface BlockCell extends Rect {
  text: string;
  value: number | null;
}

export interface Block {
  rows: number;
  cols: number;
  cells: BlockCell[];
}

export type TableId = 'source' | 'dest';

export interface TableSelection {
  /** 拖选/Shift 扩展的起点。 */
  anchor: Coord;
  /** 当前焦点格。 */
  focus: Coord;
}

export type ConflictMode = 'move' | 'split';

export type ClipboardKind = 'block' | 'text';

export interface ClipboardPayload {
  kind: ClipboardKind;
  block: Block;
  /** 实际复制范围（已经外扩到完整合并块）。 */
  originRect?: Rect;
  originTable?: TableId;
  /** 系统剪贴板读入的原始文本，便于核对。 */
  rawText?: string;
  label: string;
}

export interface Conflict {
  cell: Cell;
  /** 目标合并块被粘贴区域切到的部分（绝对坐标）。 */
  intersection: Rect;
  /** 拆开时，保留下来的碎片里承接原文/原值的那个。 */
  keepFragment: Rect | null;
}

export interface MoveCandidate {
  anchor: Coord;
  dr: number;
  dc: number;
  note: string;
}

export interface PasteRequest {
  start: Coord;
  mode: ConflictMode;
  simplify: boolean;
  /** 移动模式下用户选中的候选起点序号。 */
  candidateIndex?: number;
}

export interface BlockSummaryItem extends Rect {
  text: string;
  value: number | null;
}

export interface PastePlan {
  ok: boolean;
  error: string | null;
  mode: ConflictMode;
  simplify: boolean;
  /** 用户请求的起点。 */
  requested: Coord;
  requestedRegion: Rect;
  /** 实际使用的起点（移动模式下可能是候选位置）。 */
  anchor: Coord;
  moved: { dr: number; dc: number };
  candidates: MoveCandidate[];
  region: Rect;
  growth: { rows: number; cols: number };
  /** 请求起点上被切开的合并块。 */
  conflicts: Conflict[];
  /** 拆分产生的新单元格（预览高亮用）。 */
  fragments: Cell[];
  splitCount: number;
  overwrittenCount: number;
  block: Block;
  blockSummary: BlockSummaryItem[];
  /** 预览结果就是提交后的表格，保证“所见即所得”。 */
  resultingGrid: Grid | null;
  /** 原表尺寸，用于在预览里标出扩张出来的区域。 */
  rowsBefore: number;
  colsBefore: number;
  notes: string[];
}
