import type { Activity, CartLine, Product } from './types'

export const PRODUCTS: Product[] = [
  { id: 'P1', name: '手账笔记本', priceCents: 2500, category: '纸品', groupId: 'paper' },
  { id: 'P2', name: '和纸胶带', priceCents: 1250, category: '纸品', groupId: 'paper' },
  { id: 'P3', name: '明信片套装', priceCents: 1800, category: '纸品', groupId: 'paper' },
  { id: 'P4', name: '金属钢笔', priceCents: 4500, category: '文具', groupId: 'stationery' },
  { id: 'P5', name: '中性笔3支装', priceCents: 1500, category: '文具', groupId: 'stationery' },
  { id: 'P6', name: '帆布收纳包', priceCents: 3990, category: '杂货', groupId: 'grocery' },
  { id: 'P7', name: '陶瓷杯垫', priceCents: 2200, category: '杂货', groupId: 'grocery' },
]

export const ACTIVITIES: Activity[] = [
  {
    id: 'A',
    name: '开学季活动',
    rules: [
      {
        id: 'A1', name: '纸品满2件减¥5', type: 'group-buy', order: 1, mutexGroup: '纸品多买减',
        productGroupId: 'paper', minQty: 2, offCents: 500,
        desc: '纸品组商品合计满 2 件, 减 ¥5.00',
      },
      {
        id: 'A2', name: '纸品满3件减¥9', type: 'group-buy', order: 2, mutexGroup: '纸品多买减',
        productGroupId: 'paper', minQty: 3, offCents: 900,
        desc: '纸品组商品合计满 3 件, 减 ¥9.00; 与「纸品满2件减¥5」同组互斥',
      },
      {
        id: 'A3', name: '整单满¥100减¥12', type: 'order-threshold', order: 3, mutexGroup: '整单满减',
        thresholdCents: 10000, offCents: 1200,
        desc: '整单商品合计满 ¥100.00, 减 ¥12.00',
      },
      {
        id: 'A4', name: '整单满¥150减¥25', type: 'order-threshold', order: 4, mutexGroup: '整单满减',
        thresholdCents: 15000, offCents: 2500,
        desc: '整单商品合计满 ¥150.00, 减 ¥25.00; 与「整单满¥100减¥12」同组互斥',
      },
      {
        id: 'A5', name: '文具券满¥60减¥12', type: 'category-coupon', order: 5, mutexGroup: '品类券',
        category: '文具', thresholdCents: 6000, offCents: 1200,
        desc: '文具类商品合计满 ¥60.00 可用, 减 ¥12.00',
      },
      {
        id: 'A6', name: '杂货券满¥40减¥10', type: 'category-coupon', order: 6, mutexGroup: '品类券',
        category: '杂货', thresholdCents: 4000, offCents: 1000,
        desc: '杂货类商品合计满 ¥40.00 可用, 减 ¥10.00; 与文具券同组互斥, 一单只能用一张品类券',
      },
    ],
  },
  {
    id: 'B',
    name: '会员日活动',
    rules: [
      {
        id: 'B1', name: '文具满2件减¥6', type: 'group-buy', order: 1, mutexGroup: '文具多买减',
        productGroupId: 'stationery', minQty: 2, offCents: 600,
        desc: '文具组商品合计满 2 件, 减 ¥6.00',
      },
      {
        id: 'B2', name: '整单满¥80减¥10', type: 'order-threshold', order: 2, mutexGroup: '整单满减',
        thresholdCents: 8000, offCents: 1000,
        desc: '整单商品合计满 ¥80.00, 减 ¥10.00',
      },
      {
        id: 'B3', name: '纸品券满¥30减¥8', type: 'category-coupon', order: 3, mutexGroup: '品类券',
        category: '纸品', thresholdCents: 3000, offCents: 800,
        desc: '纸品类商品合计满 ¥30.00 可用, 减 ¥8.00',
      },
    ],
  },
]

export interface SampleCart {
  id: string
  name: string
  lines: CartLine[]
}

export const SAMPLE_CARTS: SampleCart[] = [
  {
    id: 'C1',
    name: '伴手礼 (纸品+杂货)',
    lines: [
      { productId: 'P1', qty: 2 },
      { productId: 'P2', qty: 1 },
      { productId: 'P6', qty: 1 },
    ],
  },
  {
    id: 'C2',
    name: '开学装备 (文具+纸品)',
    lines: [
      { productId: 'P4', qty: 1 },
      { productId: 'P5', qty: 2 },
      { productId: 'P1', qty: 1 },
      { productId: 'P3', qty: 2 },
    ],
  },
  {
    id: 'C3',
    name: '杂货拼单 (可凑整单满减)',
    lines: [
      { productId: 'P6', qty: 2 },
      { productId: 'P7', qty: 1 },
      { productId: 'P2', qty: 3 },
    ],
  },
]
