// 基线校样台的全部领域类型

export type ModeId = 'screen' | 'print';
export type ColumnId = 'left' | 'right';

export type BlockKind = 'kicker' | 'title' | 'note' | 'body' | 'image' | 'caption';

/** 行内片段样式：普通 / 小字 / 突起上标符号 */
export type SegmentStyle = 'normal' | 'small' | 'sup';

export interface Segment {
  t: string;
  s?: SegmentStyle;
}

export interface ImageSpec {
  label: string;
  /** 占位图高度 px */
  height: number;
  /** 渐变色相基准 */
  hue: number;
}

export interface BlockData {
  /** 栏内稳定 id，换行 / 重排后仍可按它找回段落 */
  id: string;
  kind: BlockKind;
  /** 文本块的行内片段；与 text 二选一 */
  segments?: Segment[];
  /** 纯文本快捷方式 */
  text?: string;
  /** image 块的占位图描述 */
  image?: ImageSpec;
}

export interface ColumnData {
  blocks: BlockData[];
  /** 该栏网格起点相对全局起点的微调 px（样稿「两栏起点不同」用） */
  originShift?: number;
  /** 样稿自带的初始排版参数（与默认值合并） */
  typo?: Partial<TypoSettings>;
  lock?: boolean;
}

export interface Sample {
  id: string;
  name: string;
  desc: string;
  /** 选中样稿时建议切换的校样宽度 */
  mode?: ModeId;
  /** 样稿自带网格参数 */
  grid?: Partial<GridConfig>;
  columns: Record<ColumnId, ColumnData>;
}

/** 每栏独立的排版参数（锁住一栏后仍可改另一栏） */
export interface TypoSettings {
  /** 正文字号 px */
  bodySize: number;
  /** 正文行高倍率（无单位） */
  lineHeight: number;
  /** 正文段后空白 px */
  paraGap: number;
  /** 标题字号 px */
  titleSize: number;
  /** 说明小字字号 px */
  noteSize: number;
}

export type MarkerMode = 'drift' | 'all' | 'off';

export interface GridConfig {
  /** 网格间距 px */
  pitch: number;
  /** 全局起点：相对栏纸顶边的 y px */
  origin: number;
  show: boolean;
  /** true = 网格线覆盖在真实文字之上；false = 衬在文字之下 */
  above: boolean;
  markerMode: MarkerMode;
  /** 叠加「变动前」基线位置 */
  showBefore: boolean;
  /** 显示试排消耗留白的斜纹带 */
  showSnapBands: boolean;
  /** 对齐判定容差 px */
  tol: number;
}

/** 试排落到某个块上的实际覆盖样式 */
export interface SnapOverride {
  /** 该块采用的网格倍数行距目标 px（报告 / CSV 用） */
  pitchPx?: number;
  /** 实际下发的无单位行高倍率 = pitchPx / 块字号（倍率会按各片段字号继承，避免突起符号撑行） */
  pitchRatio?: number;
  /** 段前补白 / 内边距 px（把首基线推到下一条网格线） */
  padBeforePx: number;
}

export interface SnapRow {
  blockId: string;
  kind: BlockKind;
  lines: number;
  pitchFrom: number;
  pitchTo: number | null;
  leadingAddedPx: number;
  padAddedPx: number;
}

export interface SnapPlan {
  scope: 'block' | 'column';
  blockId?: string;
  overrides: Record<string, SnapOverride>;
  rows: SnapRow[];
  /** 整栏 / 目标块实测新增纵向留白 px */
  totalAddedPx: number;
  /** 折合多少格 */
  totalGridUnits: number;
  /** 试排后实测最大基线偏移 px */
  verifiedMaxOffset: number;
  at: number;
}

export interface ColState {
  typo: TypoSettings;
  lock: boolean;
  originShift: number;
  snap: SnapPlan | null;
}

/** 选中一行的稳定锚点：块 id + 块文本字符偏移，重折行后可重新解析到行 */
export interface Selection {
  col: ColumnId;
  blockId: string;
  charOffset: number;
}

// ---- 测量结果 ----

export interface LineMetric {
  /** `${blockId}#${lineIndex}` */
  key: string;
  blockId: string;
  lineIndex: number;
  /** 行首字符在 block.textContent 中的下标 */
  charStart: number;
  /** 行尾字符下标（不含） */
  charEnd: number;
  text: string;
  /** 真实基线 y，相对栏纸 padding 原点（= 无边框纸顶） */
  baselineY: number;
  /** 主字体文本框上下沿（字符 Range 矩形，同行一致） */
  textTop: number;
  textBottom: number;
  /** 该行所有字符（含小字 / 上标）的墨迹框上下沿，用于覆盖审计 */
  inkTop: number;
  inkBottom: number;
  left: number;
  right: number;
  /** 到下一行的基线间距 */
  pitch: number | null;
}

export interface BlockMetric {
  id: string;
  kind: BlockKind;
  top: number;
  bottom: number;
  height: number;
  textLength: number;
  lines: LineMetric[];
}

export interface ColumnMetrics {
  blocks: BlockMetric[];
  lines: LineMetric[];
  width: number;
  height: number;
  measuredAt: number;
}

export interface GridHit {
  /** 网格线序号 */
  k: number;
  /** 最近网格线 y */
  gridY: number;
  /** baseline - gridY，正 = 基线在网格线下方 */
  delta: number;
  aligned: boolean;
}

export interface LineCompareRow {
  key: string;
  blockId: string;
  lineIndex: number;
  charStart: number;
  charEnd: number;
  text: string;
  after: LineMetric;
  before: LineMetric | null;
  afterHit: GridHit;
  beforeHit: GridHit | null;
}

export interface ColumnCompare {
  col: ColumnId;
  rows: LineCompareRow[];
  firstWorsen: LineCompareRow | null;
  firstImprove: LineCompareRow | null;
  driftAfter: number;
  driftBefore: number;
}

export interface AuditIssue {
  col: ColumnId;
  severity: 'warn' | 'bad';
  message: string;
  blockId?: string;
  lineKey?: string;
}
