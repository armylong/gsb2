// 领域模型：所有条款都是课堂自定的假规则
export type Purpose = 'classroom' | 'board' | 'public'

export const PURPOSE_LABEL: Record<Purpose, string> = {
  classroom: '课堂',
  board: '展板',
  public: '公开示例',
}

// 分享范围从小到大：课堂 < 展板 < 公开示例
export const PURPOSE_RANK: Record<Purpose, number> = {
  classroom: 0,
  board: 1,
  public: 2,
}

/** 一套完整的假条件（来自某个假来源） */
export interface ConditionSet {
  id: string
  /** 条件来源，例如“图库甲·课堂练习条款” */
  source: string
  /** 允许裁切 */
  allowCrop: boolean
  /** 允许的最大分享范围 */
  maxScope: Purpose
  /** 要求注明出处 */
  requireAttribution: boolean
  /** 出处栏里同来源是否允许合并成一行 */
  allowMergedCredit: boolean
}

export interface Material {
  id: string
  title: string
  /** 程序生成的假图（SVG data URI） */
  image: string
  /** 一张素材可以有多套条件，选用其中完整一套即可 */
  sets: ConditionSet[]
}

/** 小报版面上的一次引用 */
export interface Usage {
  id: string
  materialId: string
  /** 版面位置，例如“头版·左上图” */
  slot: string
  /** 这次引用是否裁切了图片 */
  cropped: boolean
  /** 这次引用填写的署名，空串表示未填 */
  attribution: string
}

export type IssueKind = 'crop' | 'scope' | 'attribution'

export interface Issue {
  usageId: string
  kind: IssueKind
  message: string
}
