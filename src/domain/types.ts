export type SpeedUnit = 'kmh' | 'mph'
export type WheelUnit = 'mm' | 'in'

export interface Chainring {
  id: string
  /** 齿数 */
  teeth: number
  /** 前盘中心线到车架中线的距离 (mm), 越大越靠外侧 */
  chainlineMm: number
}

export interface Cog {
  /** 齿数 */
  teeth: number
  /** 飞轮片中心线到车架中线的距离 (mm), 越大越靠外侧(小飞轮一侧) */
  chainlineMm: number
}

export interface GearSelection {
  ringIndex: number
  cogIndex: number
}

export interface BikeSetup {
  id: string
  name: string
  blurb: string
  chainrings: Chainring[]
  /** 由小到大 (由难到易) */
  cogs: Cog[]
  /** 默认轮周 (mm) */
  wheelCircumferenceMm: number
  /** 链条横向偏移上限 (mm), 超过即视为受限档 */
  chainlineLimitMm: number
  /** 飞轮片中心距, 用于说明文字 */
  cassetteSpacingMm: number
  /** 教学点标签 */
  teachingTags: string[]
  /** 换档练习的示例起点/目标: 一组会跨受限档, 一组全程安全 */
  shiftDemo: {
    crossing: { from: GearSelection; to: GearSelection }
    safe: { from: GearSelection; to: GearSelection }
  }
}

export interface Gear {
  ringIndex: number
  cogIndex: number
  ringTeeth: number
  cogTeeth: number
  ratio: number
  /** 每踩一圈前进的米数 */
  developmentM: number
  /** 链条中心线与飞轮片中心线的横向距离 mm */
  chainlineMm: number
  /** 超出链条偏移上限 */
  restricted: boolean
}

