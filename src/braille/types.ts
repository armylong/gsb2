/**
 * 盲文校样核心类型。
 *
 * 点号约定（标准 6 点格，从左上到右下）：
 *   1 4
 *   2 5
 *   3 6
 */

export type DotNumber = 1 | 2 | 3 | 4 | 5 | 6;

/** 一个点格的语义类别 */
export type CellKind =
  | 'letter' // 基础英文字母（a-z / A-Z 的基形）
  | 'digit' // 数字（数字模式下 a-j 同形）
  | 'punct' // 常用标点
  | 'space' // 空格（无点，占一个格位）
  | 'indicator' // 程序自动添加的提示点（大写点 6 / 数字号 3456）
  | 'unsupported'; // 暂不支持字符的占位格

export interface BrailleCell {
  /** 编译期唯一 id，如 `cell-0-7` */
  id: string;
  /** 抬起的点号，升序 */
  dots: DotNumber[];
  kind: CellKind;
  /** 是否为程序添加、原文中不存在的提示点 */
  added: boolean;
  /** 对应的原文 UTF-16 偏移区间（textarea / selection API 使用同一套偏移） */
  sourceStart: number;
  sourceEnd: number;
  /** 面向用户的名称，如「字母 A」「数字 3」「逗号」「大写提示点」 */
  label: string;
  /** indicator 专用：它所修饰的原文区间与文本 */
  modifierOf?: { start: number; end: number; text: string; kind: 'capital' | 'number' };
  /** unsupported 专用：原因说明 */
  unsupported?: { char: string; codePoint: number; reason: string; category: string };
}

export interface UnsupportedMark {
  offset: number;
  end: number;
  char: string;
  codePoint: number;
  reason: string;
  category: string;
}

/** 一个「词」= 一段不含空格/换行的原文；内部由若干不可拆簇组成 */
export interface CompiledWord {
  id: string;
  start: number;
  end: number;
  /** 该词展开的全部点格（阅读顺序） */
  cells: BrailleCell[];
  /** 不可拆分的点格簇：提示点必须和它修饰的字符在同一行 */
  clusters: BrailleCell[][];
  /** 原文片段 */
  text: string;
}

export type Block =
  | { type: 'word'; word: CompiledWord }
  | { type: 'space'; cell: BrailleCell }
  | { type: 'hardbreak'; offset: number };

export interface DigitRunInfo {
  start: number;
  end: number;
  digits: string;
  signCellId: string;
  digitCellIds: string[];
  lastDigitCellId: string;
}

export interface CompiledDoc {
  source: string;
  /** 全部点格，阅读顺序 */
  cells: BrailleCell[];
  /** 给排版引擎的块序列 */
  blocks: Block[];
  unsupported: UnsupportedMark[];
  digitRuns: DigitRunInfo[];
  /** 每个码点起始 UTF-16 偏移 -> 该码点的 UTF-16 长度（BMP=1，星面=2） */
  charLengths: Map<number, number>;
}

export interface Spec {
  /** 每行格数（点格数，含空格与提示点） */
  cols: number;
  /** 每页行数 */
  linesPerPage: number;
}

export interface PlacedCell {
  cell: BrailleCell;
  /** 全局行序号（跨页连续） */
  lineIndex: number;
  /** 行内列号（0 起） */
  col: number;
  pageIndex: number;
  lineInPage: number;
}

export type LineBreakKind = 'end' | 'hard' | 'word' | 'split' | 'full';

export interface LayoutLine {
  index: number;
  pageIndex: number;
  lineInPage: number;
  cells: PlacedCell[];
  /** 本行结束原因 */
  breakKind: LineBreakKind;
  /** 本行是长词拆分后的续行 */
  splitBefore: boolean;
  /** 本行末尾在长词中间断开（下一行继续同一个词） */
  splitAfter: boolean;
}

export interface LayoutPage {
  index: number;
  lines: LayoutLine[];
}

/** 数字串末位恰好顶到某行行尾的命中记录 */
export interface EdgeHit {
  runStart: number;
  runEnd: number;
  digits: string;
  pageIndex: number;
  lineIndex: number;
  lineInPage: number;
  col: number;
}

export interface Layout {
  spec: Spec;
  lines: LayoutLine[];
  pages: LayoutPage[];
  /** cellId -> 放置信息 */
  placements: Map<string, PlacedCell>;
  /** 原文每个字符起始偏移 -> 它的主点格（非提示点）放置信息 */
  primaryByOffset: Map<number, PlacedCell>;
  edgeHits: EdgeHit[];
  totalCells: number;
  totalPages: number;
}

export interface Pos {
  page: number;
  line: number; // 全局行号
  row: number; // 页内行号
  col: number;
}

export interface MoveSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  wide: Pos;
  narrow: Pos;
  count: number;
  /** 段内每个发生移动的字符偏移 */
  offsets: number[];
}

export interface DiffResult {
  segments: MoveSegment[];
  /** 所有发生换行/换页的原文起始偏移 */
  movedOffsets: Set<number>;
  changedCharCount: number;
  lineChangeCount: number;
  pageChangeCount: number;
}
