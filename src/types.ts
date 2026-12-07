// 金额一律用「分」(整数) 表示, 展示时再格式化成元。

export interface Product {
  id: string
  name: string
  priceCents: number
  category: string // 品类, 如 纸品 / 文具 / 杂货
  groupId: string // 多买减分组, 如 paper / stationery / grocery
}

export interface CartLine {
  productId: string
  qty: number
}

export type RuleType = 'group-buy' | 'order-threshold' | 'category-coupon'

export interface Rule {
  id: string
  name: string
  type: RuleType
  order: number // 指定顺序: 求值、互斥保留、平分尾数并列时都按它
  mutexGroup: string // 同组互斥: 同一 mutexGroup 的规则一张单只能用一条
  offCents: number
  // group-buy 参数
  productGroupId?: string
  minQty?: number
  // order-threshold / category-coupon 参数
  thresholdCents?: number
  // category-coupon 参数
  category?: string
  desc: string
}

export interface Activity {
  id: string
  name: string
  rules: Rule[]
}

/** 清单展开后的「单件」, 同一种买两件就是两条, 各自分摊 */
export interface UnitLine {
  key: string // `${lineIndex}-${unitIndex}`
  lineIndex: number
  unitIndex: number // 行内第几件, 从 1 开始
  productId: string
  name: string
  category: string
  groupId: string
  amountCents: number // 单件金额 = 商品单价
}

export interface RuleEval {
  rule: Rule
  eligible: boolean
  /** 未达门槛时的具体原因, 达标时为空串 */
  reason: string
  /** 进度说明, 如 "纸品组 1/2 件" */
  progress: string
  /** 该规则覆盖的单件 key */
  participantKeys: string[]
}

export interface Plan {
  ruleIds: string[]
  discountCents: number
  payCents: number
}

/** 一张已确认的练习小票 (快照, 之后改清单/换活动都不影响它) */
export interface Receipt {
  id: string
  seq: number
  createdAt: string
  activityName: string
  lines: { productId: string; name: string; priceCents: number; qty: number }[]
  units: ReceiptUnit[]
  appliedRules: Rule[]
  subtotalCents: number
  discountCents: number
  payCents: number
  refunds: RefundRecord[]
}

export interface ReceiptUnit {
  key: string
  name: string
  unitIndex: number
  amountCents: number
  allocCents: number // 分摊到的优惠
  payCents: number // 单件实付 = amountCents - allocCents
  refunded: boolean
}

export interface RefundRecord {
  id: string
  seq: number
  createdAt: string
  unitKeys: string[]
  amountCents: number
}
