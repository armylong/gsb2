import type { ColLeaf, DataCell, HeaderCell, RowLeaf, TableDef } from './types'

function cell(
  id: string,
  row: number,
  col: number,
  value: string,
  extra: Partial<DataCell> = {},
): DataCell {
  return { id, row, col, rowSpan: 1, colSpan: 1, value, kind: 'number', ...extra }
}

function header(
  id: string,
  axis: 'row' | 'col',
  level: number,
  text: string,
  start: number,
  span: number,
): HeaderCell {
  return { id, axis, level, text, start, span }
}

/* ------------------------------------------------------------------ */
/* 普通表：没有任何合并格，表头逐格重复                                  */
/* ------------------------------------------------------------------ */

const plainRows: RowLeaf[] = [
  { id: 'p-r0', label: '东校区 · 一班' },
  { id: 'p-r1', label: '东校区 · 二班' },
  { id: 'p-r2', label: '西校区 · 一班' },
  { id: 'p-r3', label: '西校区 · 二班' },
  { id: 'p-r4', label: '北校区 · 一班' },
  { id: 'p-r5', label: '北校区 · 二班' },
]

const plainCols: ColLeaf[] = [
  { id: 'p-c0', label: '1 月 · 场次' },
  { id: 'p-c1', label: '1 月 · 人次' },
  { id: 'p-c2', label: '2 月 · 场次' },
  { id: 'p-c3', label: '2 月 · 人次' },
]

const plainCampus = ['东校区', '东校区', '西校区', '西校区', '北校区', '北校区']
const plainClass = ['一班', '二班', '一班', '二班', '一班', '二班']

const plainRowHeaders: HeaderCell[] = []
for (let r = 0; r < plainRows.length; r += 1) {
  plainRowHeaders.push(header(`p-rh-c${r}`, 'row', 0, plainCampus[r], r, 1))
  plainRowHeaders.push(header(`p-rh-k${r}`, 'row', 1, plainClass[r], r, 1))
}

const plainMonth = ['1 月', '1 月', '2 月', '2 月']
const plainMeasure = ['场次', '人次', '场次', '人次']
const plainColHeaders: HeaderCell[] = []
for (let c = 0; c < plainCols.length; c += 1) {
  plainColHeaders.push(header(`p-ch-m${c}`, 'col', 0, plainMonth[c], c, 1))
  plainColHeaders.push(header(`p-ch-j${c}`, 'col', 1, plainMeasure[c], c, 1))
}

const plainValues: Record<string, string> = {
  '东一班': '12 / 386',
  '东二班': '9 / 271',
  '西一班': '15 / 402',
  '西二班': '8 / 198',
  '北一班': '11 / 305',
  '北二班': '6 / 164',
}
const campusKey = ['东', '东', '西', '西', '北', '北']
const plainCells: DataCell[] = []
for (let r = 0; r < plainRows.length; r += 1) {
  for (let c = 0; c < plainCols.length; c += 1) {
    const base = plainValues[campusKey[r] + plainClass[r]]
    const [a, b] = base.split(' / ')
    const value = plainMeasure[c] === '场次' ? a : b
    plainCells.push(cell(`p-cell-${r}-${c}`, r, c, value))
  }
}

export const plainTable: TableDef = {
  id: 'plain',
  title: '普通表：各校区培训班开班情况',
  note: '没有合并表头。行标题为「校区 → 班级」，列标题为「月份 → 计量方式」；「一班」在三个校区各出现一次，属于不同分组。',
  rowLevelLabels: ['校区', '班级'],
  colLevelLabels: ['月份', '计量方式'],
  rows: plainRows,
  cols: plainCols,
  rowHeaders: plainRowHeaders,
  colHeaders: plainColHeaders,
  cells: plainCells,
  bindings: {},
}

/* ------------------------------------------------------------------ */
/* 分组表：合并表头、同名不同组、跨列备注与小计                          */
/* ------------------------------------------------------------------ */

const groupedRows: RowLeaf[] = [
  { id: 'g-r0', label: '东校区 · 一班' },
  { id: 'g-r1', label: '东校区 · 二班' },
  { id: 'g-r2', label: '东校区 · 三班' },
  { id: 'g-r3', label: '西校区 · 一班' },
  { id: 'g-r4', label: '西校区 · 二班' },
  { id: 'g-r5', label: '全区合计 · 小计' },
]

const groupedCols: ColLeaf[] = [
  { id: 'g-c0', label: '1 月 · 场次' },
  { id: 'g-c1', label: '1 月 · 人次' },
  { id: 'g-c2', label: '2 月 · 场次' },
  { id: 'g-c3', label: '2 月 · 人次' },
  { id: 'g-c4', label: '3 月 · 场次' },
  { id: 'g-c5', label: '3 月 · 人次' },
]

const groupedRowHeaders: HeaderCell[] = [
  header('g-rh-east', 'row', 0, '东校区', 0, 3),
  header('g-rh-east-1', 'row', 1, '一班', 0, 1),
  header('g-rh-east-2', 'row', 1, '二班', 1, 1),
  header('g-rh-east-3', 'row', 1, '三班', 2, 1),
  header('g-rh-west', 'row', 0, '西校区', 3, 2),
  // 与东校区的一班同名，但归在西校区下
  header('g-rh-west-1', 'row', 1, '一班', 3, 1),
  header('g-rh-west-2', 'row', 1, '二班', 4, 1),
  header('g-rh-total', 'row', 0, '全区合计', 5, 1),
  header('g-rh-total-sub', 'row', 1, '小计', 5, 1),
]

const groupedColHeaders: HeaderCell[] = [
  header('g-ch-m1', 'col', 0, '1 月', 0, 2),
  header('g-ch-m1-j1', 'col', 1, '场次', 0, 1),
  header('g-ch-m1-j2', 'col', 1, '人次', 1, 1),
  header('g-ch-m2', 'col', 0, '2 月', 2, 2),
  header('g-ch-m2-j1', 'col', 1, '场次', 2, 1),
  header('g-ch-m2-j2', 'col', 1, '人次', 3, 1),
  header('g-ch-m3', 'col', 0, '3 月', 4, 2),
  header('g-ch-m3-j1', 'col', 1, '场次', 4, 1),
  header('g-ch-m3-j2', 'col', 1, '人次', 5, 1),
]

const groupedCells: DataCell[] = []
for (let r = 0; r < 5; r += 1) {
  for (let c = 0; c < 6; c += 1) {
    if (r === 4 && c >= 2 && c <= 3) continue
    groupedCells.push(cell(`g-cell-${r}-${c}`, r, c, String(40 + r * 9 + c * 7)))
  }
}
// 横跨两列（2 月场次 + 2 月人次）的备注格
groupedCells.push(
  cell('g-cell-note', 4, 2, '含补录 7 人', { colSpan: 2, kind: 'note' }),
)
// 小计格横跨全部 6 列，普通推断会得到多个同级标题，必须显式指定
groupedCells.push(cell('g-cell-total', 5, 0, '合计 1,284', { colSpan: 6 }))

export const groupedTable: TableDef = {
  id: 'grouped',
  title: '分组表：各校区培训班月度统计',
  note:
    '带合并表头。行标题「校区 → 班级」，列标题「月份 → 计量方式」。示例中故意放了几处显式关联用于演示：' +
    '跨两列备注绑定「2 月」；小计绑定「1 月 / 2 月 / 3 月」；另有 3 个数据格分别带重复引用、缺失引用和指向普通数字格的引用。',
  rowLevelLabels: ['校区', '班级'],
  colLevelLabels: ['月份', '计量方式'],
  rows: groupedRows,
  cols: groupedCols,
  rowHeaders: groupedRowHeaders,
  colHeaders: groupedColHeaders,
  cells: groupedCells,
  bindings: {
    // 跨两列备注：推断会同时命中「场次」「人次」，显式收敛到上级「2 月」
    'g-cell-note': [{ headerId: 'g-ch-m2' }],
    // 小计：横跨 6 列，显式关联三个月份
    'g-cell-total': [
      { headerId: 'g-ch-m1' },
      { headerId: 'g-ch-m2' },
      { headerId: 'g-ch-m3' },
    ],
    // 演示：重复引用同一标题
    'g-cell-0-5': [
      { headerId: 'g-ch-m3-j2' },
      { headerId: 'g-ch-m3-j2' },
    ],
    // 演示：引用不存在的标题（缺失引用）
    'g-cell-2-1': [{ headerId: 'g-ch-deleted-demo' }],
    // 演示：引用指向普通数字格
    'g-cell-3-0': [{ headerId: 'g-cell-0-0' }],
  },
}

export const sampleTables: TableDef[] = [plainTable, groupedTable]
