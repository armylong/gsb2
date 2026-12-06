// 断词校样引擎的核心类型定义

/** 断点来源 */
export type BreakOrigin = 'dictionary' | 'hard' | 'custom'

/** 一个合法断点：在 token 文本 index 之前断开（左半段为 text.slice(0, index)） */
export interface BreakPoint {
  index: number
  origin: BreakOrigin
  /** 该断点是否由原文中已有的连字符产生（断行时连字符本来就存在，复制时保留） */
  hard: boolean
}

/** 源文里的一个词/不可断编号/空白 */
export interface WordToken {
  kind: 'word'
  id: string
  /** 在全文中的字符偏移 */
  start: number
  end: number
  /** 原文片段 */
  text: string
  /** 去掉首尾标点后的字母/数字核心范围（相对 text） */
  coreStart: number
  coreEnd: number
  /** 该次出现可用的全部断点（按 index 升序） */
  breaks: BreakPoint[]
  /** 编号类整段不可断（如 (3)、§12、No. 7） */
  unbreakable: boolean
  /** 与下一个词粘连，中间禁止换行（No. / Fig. 等编号引导词） */
  glueAfter: boolean
  /** 同形词在全文中的出现序号（从 0 起） */
  occurrence: number
}

export interface SpaceToken {
  kind: 'space'
  id: string
  start: number
  end: number
  text: string
  /** 段落分隔（一个或多个空行），排版时强制另起一段 */
  paragraphBreak: boolean
}

export type Token = WordToken | SpaceToken

/** 排版后一行里的一个可视片段 */
export interface Fragment {
  /** 所属 token id（空白片段也保留） */
  tokenId: string
  text: string
  /** 对应源文的字符区间；行尾临时软连字符不在源文内，故 end 不含它 */
  srcStart: number
  srcEnd: number
  /** 本行末尾是否带连字符 */
  hyphen: 'none' | 'soft' | 'hard'
  /** 断点来源（仅 hyphen !== 'none' 时有意义） */
  origin?: BreakOrigin
  /** 该片段是否为无合法断点而溢出栏宽 */
  overflow: boolean
}

export interface LayoutLine {
  id: string
  index: number
  paragraph: number
  fragments: Fragment[]
  /** 段落首行 */
  paragraphStart: boolean
  overflow: boolean
}

export interface LayoutResult {
  lines: LayoutLine[]
  width: number
  fontSize: number
  /** 溢出（无合法断点）次数 */
  overflowCount: number
}

export interface MeasureFn {
  (text: string): number
}

/**
 * 某次出现的断点覆盖，键为 `词形#出现序号`（如 `demonstration#1`）；
 * 值为断点 index 集合（相对该 token 文本），空数组表示该出现禁用全部断点。
 */
export type OverrideMap = Record<string, number[]>

export interface CriticalInfo {
  /** 刚好能不溢出排下的最小栏宽（px，向上取整到 0.5） */
  width: number
  overflow: boolean
}
