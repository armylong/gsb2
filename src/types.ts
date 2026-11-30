// 领域类型: 展区 / 牌匾单件 / 老链接登记
export interface Zone {
  id: string
  name: string
  intro: string
}

export type PlaqueShape = 'horizontal' | 'vertical' | 'fan' | 'gourd'

export interface Plaque {
  id: string
  zoneId: string
  /** 匾文 */
  title: string
  dynasty: string
  calligrapher: string
  shape: PlaqueShape
  /** 园内悬挂位置 */
  location: string
  description: string
  /** 模拟接口对这件资料加载明显偏慢, 用于验证快速后退的焦点竞争 */
  slow?: boolean
}

export type LegacyStatus = 'moved' | 'withdrawn'

/** 旧链接登记: 资料被移到新展区或撤下时, 老 id 仍能查到状态说明 */
export interface LegacyEntry {
  oldId: string
  oldTitle: string
  oldZoneId: string
  status: LegacyStatus
  /** moved 时指向现在的单件 id; withdrawn 时为空 */
  newId?: string
  note: string
}

/** fetchPlaque 的四种结果: 正常 / 已移动 / 已撤下 / 查无此物 */
export type PlaqueLookup =
  | { kind: 'ok'; plaque: Plaque }
  | { kind: 'moved'; legacy: LegacyEntry; plaque: Plaque }
  | { kind: 'withdrawn'; legacy: LegacyEntry }
  | { kind: 'unknown'; id: string }
