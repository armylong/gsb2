export interface Rule {
  id: string
  name: string
  find: string
  replace: string
  /** 勾选后 ? * + 按普通字符查找 */
  literalsOnly: boolean
  enabled: boolean
}

export interface Label {
  id: string
  title: string
  body: string
}

export interface AppliedSpanRecord {
  /** 命中的 stableId，用于应用后从差异跳回对应命中行 */
  matchId: string
  ruleId: string
  start: number
  end: number
  oldText: string
  newText: string
  zeroLength: boolean
}

export interface HistoryEntry {
  id: string
  /** 一次“应用”动作的时间戳，整批可一次撤销 */
  timestamp: number
  labelId: string
  labelTitle: string
  before: string
  after: string
  spans: AppliedSpanRecord[]
  /** 应用前仍然有效的勾选，撤销后恢复 */
  restoredSelection: string[]
}

export interface AppData {
  version: 1
  rules: Rule[]
  labels: Label[]
  history: HistoryEntry[]
}

export const STORAGE_KEY = 'label-wildcard-replacer:v1'
