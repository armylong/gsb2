/** 四类示例的静态内容数据（课程页语境）。 */

export interface MarkerDef {
  id: string
  label: string
  hint: string
  disabled?: boolean
}

export const MARKERS: MarkerDef[] = [
  { id: 'vue', label: 'Vue 3', hint: '框架' },
  { id: 'ts', label: 'TypeScript', hint: '语言' },
  { id: 'a11y', label: '无障碍', hint: 'A11y' },
  { id: 'css', label: '样式令牌', hint: 'CSS' },
  { id: 'workshop', label: '直播实训', hint: '互动' },
  { id: 'core', label: '核心必修', hint: '锁定项', disabled: true },
]

export interface Lesson {
  id: string
  index: number
  title: string
  meta: string
  duration: string
  locked?: boolean
}

export const LESSONS: Lesson[] = [
  { id: 'l1', index: 1, title: '课程导论：这门课怎么学', meta: '视频', duration: '08:24' },
  { id: 'l2', index: 2, title: '图例与开关的语义基础', meta: '视频 + 讲义', duration: '12:05' },
  { id: 'l3', index: 3, title: '颜色不是唯一线索', meta: '视频', duration: '15:40' },
  { id: 'l4', index: 4, title: '高对比与系统样式对接', meta: '实操', duration: '18:12' },
  { id: 'l5', index: 5, title: '键盘与焦点验收', meta: '测验 · 6 题', duration: '10:36' },
  { id: 'l6', index: 6, title: '结业项目：验收页自查', meta: '锁定', duration: '未解锁', locked: true },
]

export type LegendMarkKind =
  | 'checked'
  | 'unchecked'
  | 'disabled'
  | 'focus'
  | 'current'
  | 'warning'
  | 'text-on'
  | 'text-off'
  | 'text-selected'
  | 'text-disabled'
  | 'text-focus'
  | 'text-warning'

export interface LegendItem {
  id: string
  name: string
  kind: '图形' | '短文字'
  mark: LegendMarkKind
  text?: string
  probe?: string
}

/** 图例矩阵的行：前 6 行靠图形，后 6 行靠短文字。 */
export const LEGEND_ITEMS: LegendItem[] = [
  { id: 'lg-checked', name: '已选择', kind: '图形', mark: 'checked', probe: 'lm-checked-box' },
  { id: 'lg-unchecked', name: '未选择', kind: '图形', mark: 'unchecked', probe: 'lm-unchecked-box' },
  { id: 'lg-disabled', name: '不可用', kind: '图形', mark: 'disabled', probe: 'lm-disabled-box' },
  { id: 'lg-focus', name: '键盘焦点', kind: '图形', mark: 'focus', probe: 'lm-focus-ring' },
  { id: 'lg-current', name: '当前项', kind: '图形', mark: 'current', probe: 'lm-current-mark' },
  { id: 'lg-warning', name: '警告', kind: '图形', mark: 'warning', probe: 'lm-warning-triangle' },
  { id: 'tx-on', name: '文字·开', kind: '短文字', mark: 'text-on', text: '开' },
  { id: 'tx-off', name: '文字·关', kind: '短文字', mark: 'text-off', text: '关' },
  { id: 'tx-selected', name: '文字·已选', kind: '短文字', mark: 'text-selected', text: '已选' },
  { id: 'tx-disabled', name: '文字·不可用', kind: '短文字', mark: 'text-disabled', text: '不可用' },
  { id: 'tx-focus', name: '文字·焦点', kind: '短文字', mark: 'text-focus', text: '焦点' },
  { id: 'tx-warning', name: '文字·警告', kind: '短文字', mark: 'text-warning', text: '警告' },
]

export const LEGEND_SIZES = [
  { px: 12, label: '12px' },
  { px: 14, label: '14px' },
  { px: 18, label: '18px' },
  { px: 24, label: '24px' },
] as const
