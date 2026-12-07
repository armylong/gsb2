export type Axis = 'row' | 'col'

export interface HeaderCell {
  id: string
  axis: Axis
  /** 0 = 最外层表头，1 = 下一级，依此类推 */
  level: number
  text: string
  /** 覆盖的正文行 / 列起始下标（0 基） */
  start: number
  /** 覆盖的行数 / 列数 */
  span: number
  /** 由哪些表头合并而来；存在时表示这块表头可拆回 */
  mergedFrom?: HeaderCell[]
}

export interface RowLeaf {
  id: string
  /** 便于展示的内部标签，不一定显示 */
  label: string
}

export interface ColLeaf {
  id: string
  label: string
}

export interface DataCell {
  id: string
  /** 起始正文行（0 基） */
  row: number
  /** 起始正文列（0 基） */
  col: number
  rowSpan: number
  colSpan: number
  value: string
  kind: 'number' | 'note'
}

export interface ExplicitRef {
  headerId: string
}

export interface TableDef {
  id: string
  title: string
  note: string
  rowLevelLabels: string[]
  colLevelLabels: string[]
  rows: RowLeaf[]
  cols: ColLeaf[]
  rowHeaders: HeaderCell[]
  colHeaders: HeaderCell[]
  cells: DataCell[]
  /** dataCellId -> 显式指定的标题引用 */
  bindings: Record<string, ExplicitRef[]>
}

export type IssueCode = 'missing' | 'duplicate' | 'data-cell' | 'ambiguous' | 'out-of-range'

export interface BindingIssue {
  code: IssueCode
  refId: string
  refIndex: number
  message: string
}

export interface ExplicitResolution {
  ref: ExplicitRef
  refIndex: number
  status: 'ok' | IssueCode
  header?: HeaderCell
  targetCell?: DataCell
  message: string
}

export interface CellRelation {
  cell: DataCell
  inferredRow: HeaderCell[]
  inferredCol: HeaderCell[]
  /** 每一列、每一层推断出的表头，按层级与位置排列 */
  explicitResolutions: ExplicitResolution[]
  explicitRow: HeaderCell[]
  explicitCol: HeaderCell[]
  effectiveRow: HeaderCell[]
  effectiveCol: HeaderCell[]
  hasExplicit: boolean
  reading: string
  issues: BindingIssue[]
  inferredAmbiguous: boolean
}

export interface RelationSnapshotEntry {
  headerId: string
  text: string
  axis: Axis
  level: number
  /** 表头在正文方向的起始位置，用于判断换序 */
  start: number
  /** 在该数据格关系序列中的次序 */
  order: number
}

export interface RelationChange {
  kind: 'added' | 'lost' | 'reordered'
  headerId: string
  text: string
  axis: Axis
  level: number
  fromStart?: number
  toStart?: number
  fromOrder?: number
  toOrder?: number
  detail: string
}

export type CellMatchKind = 'id' | 'content' | 'new' | 'deleted'

export interface CellDiff {
  key: string
  match: CellMatchKind
  originalCell?: DataCell
  currentCell?: DataCell
  originalReading?: string
  currentReading?: string
  added: RelationChange[]
  lost: RelationChange[]
  reordered: RelationChange[]
  moved: boolean
}

export interface TableDiff {
  cells: CellDiff[]
  addedCells: CellDiff[]
  deletedCells: CellDiff[]
  changedCells: CellDiff[]
}

export interface InvalidatedRef {
  cellId: string
  cellReading: string
  headerId: string
  headerText: string
}

export interface ChangeRecord {
  id: number
  summary: string
  detail: string
  invalidated: InvalidatedRef[]
  createdAt: number
}
