export const PAPERS = [
  '胶版纸 80g',
  '铜版纸 128g',
  '哑粉纸 157g',
  '白卡纸 250g',
  '新闻纸 45g',
] as const;

export const SPECS = ['787×1092', '889×1194', '880×1230', '700×1000'] as const;

export const INK_COLORS = ['单黑', '双色', '四色', '四色+专金', '五色'] as const;

export type Paper = (typeof PAPERS)[number];
export type Spec = (typeof SPECS)[number];
export type InkColor = (typeof INK_COLORS)[number];

/** 表格里的列，顺序即视觉顺序，也是无表头粘贴的落列顺序。 */
export type ColumnKey =
  | 'lineNo'
  | 'batch'
  | 'jobName'
  | 'paper'
  | 'spec'
  | 'color'
  | 'qty'
  | 'remark';

export type EditableField = 'paper' | 'spec' | 'color' | 'qty' | 'remark';

export interface ColumnDef {
  key: ColumnKey;
  label: string;
  hint: string;
  editable: boolean;
  kind: 'number' | 'text' | 'select' | 'readonly';
  width: number;
}

export const COLUMNS: ColumnDef[] = [
  { key: 'lineNo', label: '行号', hint: '单据行号', editable: false, kind: 'readonly', width: 64 },
  { key: 'batch', label: '批次', hint: '批次标识', editable: false, kind: 'readonly', width: 76 },
  { key: 'jobName', label: '印件', hint: '印件名称', editable: false, kind: 'readonly', width: 168 },
  { key: 'paper', label: '纸张', hint: '用纸', editable: true, kind: 'select', width: 142 },
  { key: 'spec', label: '规格', hint: '纸张规格', editable: true, kind: 'select', width: 122 },
  { key: 'color', label: '色数', hint: '印色', editable: true, kind: 'select', width: 116 },
  { key: 'qty', label: '数量', hint: '印张数', editable: true, kind: 'number', width: 104 },
  { key: 'remark', label: '备注', hint: '交接备注', editable: true, kind: 'text', width: 220 },
];

export const EDITABLE_FIELDS: EditableField[] = ['paper', 'spec', 'color', 'qty', 'remark'];

/** 更正只能覆盖这些字段；数量变化一律走差额。 */
export type OverridableField = Exclude<EditableField, 'qty'>;
export const OVERRIDABLE_FIELDS: OverridableField[] = ['paper', 'spec', 'color', 'remark'];

export const FIELD_LABELS: Record<EditableField, string> = {
  paper: '纸张',
  spec: '规格',
  color: '色数',
  qty: '数量',
  remark: '备注',
};

export interface BatchInfo {
  id: string;
  code: string;
  customer: string;
  due: string;
  process: string;
}

export interface SheetRow {
  /** 稳定主键：排序、筛选、粘贴、更正都只认它，不认显示位置。 */
  id: string;
  lineNo: number;
  batchId: string;
  jobName: string;
  paper: string;
  spec: string;
  color: string;
  qty: number;
  remark: string;
}

export interface SheetTemplate {
  id: string;
  title: string;
  sheetNo: string;
  sheetDate: string;
  company: string;
  note: string;
  batches: BatchInfo[];
  rows: SheetRow[];
}

export interface CorrectionOverrides {
  paper?: string;
  spec?: string;
  color?: string;
  remark?: string;
}

/** 一条更正只作用于一个批次：可覆盖若干字段，并给出整批数量差额。 */
export interface Correction {
  id: string;
  batchId: string;
  source: string;
  qtyDelta: number;
  overrides: CorrectionOverrides;
  createdAt: string;
}

export type SortKey = 'sheet' | 'batch' | 'qtyDesc' | 'qtyAsc' | 'job';

export interface FilterState {
  batchId: string | 'all';
  text: string;
  onlyCorrected: boolean;
  onlyNegative: boolean;
}

export interface Selection {
  rowId: string;
  column: ColumnKey;
}

export interface SheetState {
  templateId: string;
  rows: SheetRow[];
  corrections: Correction[];
  sort: SortKey;
  filter: FilterState;
  page: number;
  pageSize: number;
  selection: Selection | null;
}

export interface CorrectionInput {
  batchId: string;
  source: string;
  qtyDelta: number;
  overrides: CorrectionOverrides;
}
