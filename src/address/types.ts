export interface FieldDef {
  /** 字段键。不同格式里同名的 key 可能含义不同（见 meaning），不共用值。 */
  key: string
  /** 输入框上显示的名称 */
  label: string
  /** 字段含义说明，用于区分同名字段 */
  meaning: string
  required: boolean
  /** 共用字段：切换地区格式时值跟随带过去 */
  shared?: boolean
  placeholder?: string
  /** 校验规则（提交时检查） */
  pattern?: RegExp
  patternHint?: string
  /** 邮签上该值前面的前缀，如「邮码：」 */
  labelPrefix?: string
}

export interface RegionFormat {
  id: string
  name: string
  description: string
  hasPostalCode: boolean
  fields: FieldDef[]
  /** 邮签行：每一行由若干字段键组成，按顺序拼接 */
  labelLines: string[][]
  /** 粘贴解析用的样例文本（中英编号混用） */
  sample: string
}

export interface ConfirmedAddress {
  formatId: string
  formatName: string
  values: Record<string, string>
}
