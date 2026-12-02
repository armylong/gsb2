import type { SamplePlan } from './types'

/** 品种 → 图标（颜色直接写在每个花组上，同品种同色） */
export const FLOWER_EMOJI: Record<string, string> = {
  郁金香: '🌷',
  洋水仙: '🌼',
  三色堇: '🪻',
  报春花: '🌸',
  牡丹: '🌸',
  芍药: '🌺',
  鸢尾: '🪻',
  绣球: '💐',
  萱草: '🌼',
  月季: '🌹',
  紫薇: '💜',
  百日草: '🌺',
  波斯菊: '🌸',
  万寿菊: '🌻',
  菊花: '🌼',
  迎春: '🌼',
  二月兰: '🪻',
  连翘: '🌼',
  樱花: '🌸',
  海棠: '🌺',
  碧桃: '🌸',
  丁香: '🪻',
  蔷薇: '🌹',
  木槿: '💜',
  虞美人: '🌺',
  向日葵: '🌻',
  美女樱: '🌸',
  桂花: '🍂',
  一串红: '🌺',
}

export function emojiFor(variety: string): string {
  return FLOWER_EMOJI[variety] ?? '🌸'
}

/**
 * 样例 A：校门口东侧 12 格长条花坛。
 * 第 6 格（下标 5，校牌基座）与第 12 格（下标 11，井盖）固定留白。
 * 刻意包含：3 月开播跨到 4 月的长花期、牡丹→芍药只隔 4/30 一天、
 * 紫薇→万寿菊隔两天、鸢尾→萱草 21 天空档等调期素材。
 */
const sampleA: SamplePlan = {
  id: 'east-relay',
  name: '样例一 · 东门接力花境',
  tagline: '12 格长条花坛 · 两格固定留白 · 春到秋 17 组花接力',
  season: { start: '2027-03-01', end: '2027-11-20' },
  cellCount: 12,
  reserved: [5, 11],
  groups: [
    { id: 'a-tulip', name: '郁金香·早花', variety: '郁金香', color: '#d94f8b', start: '2027-03-10', duration: 26, cellStart: 0, cover: 3, fixed: false },
    { id: 'a-narcissus', name: '洋水仙·黄', variety: '洋水仙', color: '#e9b400', start: '2027-03-18', duration: 28, cellStart: 1, cover: 3, fixed: false },
    { id: 'a-pansy', name: '三色堇·紫', variety: '三色堇', color: '#7c6bd6', start: '2027-03-05', duration: 30, cellStart: 6, cover: 3, fixed: false },
    { id: 'a-primrose', name: '报春花·粉', variety: '报春花', color: '#e77fb0', start: '2027-03-20', duration: 35, cellStart: 7, cover: 4, fixed: false },
    { id: 'a-peony', name: '牡丹·红', variety: '牡丹', color: '#c0335e', start: '2027-04-12', duration: 18, cellStart: 0, cover: 5, fixed: false },
    { id: 'a-iris-east', name: '鸢尾·蓝紫', variety: '鸢尾', color: '#6d5bd0', start: '2027-04-20', duration: 30, cellStart: 6, cover: 5, fixed: false },
    { id: 'a-herbpeony', name: '芍药·粉', variety: '芍药', color: '#e2607a', start: '2027-05-01', duration: 22, cellStart: 0, cover: 5, fixed: false },
    { id: 'a-iris-west', name: '鸢尾·溪畔', variety: '鸢尾', color: '#6d5bd0', start: '2027-05-20', duration: 24, cellStart: 1, cover: 4, fixed: false },
    { id: 'a-hydrangea', name: '绣球·蓝', variety: '绣球', color: '#5b8dd9', start: '2027-05-25', duration: 55, cellStart: 6, cover: 4, fixed: false },
    { id: 'a-daylily', name: '萱草·橙', variety: '萱草', color: '#ef8f3c', start: '2027-06-10', duration: 30, cellStart: 8, cover: 3, fixed: false },
    { id: 'a-rose', name: '月季灌丛（固定）', variety: '月季', color: '#c8375a', start: '2027-06-01', duration: 122, cellStart: 0, cover: 5, fixed: true },
    { id: 'a-crapemyrtle', name: '紫薇乔木（固定）', variety: '紫薇', color: '#a855c7', start: '2027-07-05', duration: 70, cellStart: 6, cover: 5, fixed: true },
    { id: 'a-zinnia', name: '百日草·玫红', variety: '百日草', color: '#e85d75', start: '2027-09-20', duration: 40, cellStart: 0, cover: 3, fixed: false },
    { id: 'a-cosmos', name: '波斯菊·粉', variety: '波斯菊', color: '#e0699b', start: '2027-08-20', duration: 45, cellStart: 6, cover: 3, fixed: false },
    { id: 'a-marigold', name: '万寿菊·橙', variety: '万寿菊', color: '#f0932b', start: '2027-09-15', duration: 40, cellStart: 9, cover: 2, fixed: false },
    { id: 'a-chrys-left', name: '菊花·金秋左', variety: '菊花', color: '#d9a400', start: '2027-10-15', duration: 37, cellStart: 0, cover: 5, fixed: false },
    { id: 'a-chrys-right', name: '菊花·金秋右', variety: '菊花', color: '#d9a400', start: '2027-10-10', duration: 42, cellStart: 6, cover: 5, fixed: false },
  ],
  offsets: {
    郁金香: 4, 洋水仙: 2, 三色堇: 3, 报春花: 5, 牡丹: 6, 鸢尾: 8, 芍药: 3,
    绣球: 9, 萱草: 7, 月季: 0, 紫薇: 0, 百日草: 12, 波斯菊: 14, 万寿菊: 11, 菊花: 10,
  },
}

/**
 * 样例 B：校门口西侧 10 格花台，第 8 格（下标 7，古树池）固定留白。
 * 左右两个区块各自走完一季；右区有虞美人→绣球 12 天空档、
 * 绣球→向日葵只隔 7/9 一天、美女樱→桂花只隔 9/19 一天等典型交接。
 */
const sampleB: SamplePlan = {
  id: 'west-dual',
  name: '样例二 · 西门双区轮播',
  tagline: '10 格花台 · 一格古树池留白 · 左右双区各 17 组轮播',
  season: { start: '2027-03-01', end: '2027-11-15' },
  cellCount: 10,
  reserved: [7],
  groups: [
    { id: 'b-jasmine', name: '迎春·金黄', variety: '迎春', color: '#e6c229', start: '2027-03-01', duration: 25, cellStart: 0, cover: 4, fixed: false },
    { id: 'b-orchid', name: '二月兰·紫', variety: '二月兰', color: '#6f7bd9', start: '2027-03-01', duration: 40, cellStart: 8, cover: 2, fixed: false },
    { id: 'b-forsythia', name: '连翘·金带', variety: '连翘', color: '#f4b942', start: '2027-03-05', duration: 28, cellStart: 2, cover: 4, fixed: false },
    { id: 'b-cherry', name: '樱花·早', variety: '樱花', color: '#f2a7c3', start: '2027-03-20', duration: 14, cellStart: 0, cover: 3, fixed: false },
    { id: 'b-crabapple', name: '海棠·粉', variety: '海棠', color: '#e87a9e', start: '2027-03-25', duration: 20, cellStart: 3, cover: 4, fixed: false },
    { id: 'b-peach', name: '碧桃·桃红', variety: '碧桃', color: '#ef6f9c', start: '2027-04-04', duration: 18, cellStart: 0, cover: 4, fixed: false },
    { id: 'b-poppy', name: '虞美人·朱红', variety: '虞美人', color: '#e8503a', start: '2027-04-08', duration: 30, cellStart: 8, cover: 2, fixed: false },
    { id: 'b-lilac', name: '丁香·淡紫', variety: '丁香', color: '#9b7ede', start: '2027-04-10', duration: 22, cellStart: 4, cover: 3, fixed: false },
    { id: 'b-rose', name: '蔷薇绿篱（固定）', variety: '蔷薇', color: '#d1495b', start: '2027-05-05', duration: 95, cellStart: 0, cover: 7, fixed: true },
    { id: 'b-hydrangea', name: '绣球·夏蓝', variety: '绣球', color: '#5b8dd9', start: '2027-05-20', duration: 50, cellStart: 8, cover: 2, fixed: false },
    { id: 'b-rosemallow', name: '木槿·紫（固定）', variety: '木槿', color: '#c76bdd', start: '2027-07-01', duration: 80, cellStart: 4, cover: 3, fixed: true },
    { id: 'b-sunflower', name: '向日葵·金', variety: '向日葵', color: '#f5a623', start: '2027-07-10', duration: 35, cellStart: 8, cover: 2, fixed: false },
    { id: 'b-verbena', name: '美女樱·紫红', variety: '美女樱', color: '#d65db1', start: '2027-08-10', duration: 40, cellStart: 8, cover: 2, fixed: false },
    { id: 'b-salvia', name: '一串红·红', variety: '一串红', color: '#d62828', start: '2027-08-20', duration: 45, cellStart: 0, cover: 4, fixed: false },
    { id: 'b-osmanthus', name: '桂花·秋香', variety: '桂花', color: '#c9922e', start: '2027-09-20', duration: 25, cellStart: 8, cover: 2, fixed: false },
    { id: 'b-chrys-left', name: '菊花·满台', variety: '菊花', color: '#d9a400', start: '2027-09-25', duration: 52, cellStart: 0, cover: 7, fixed: false },
    { id: 'b-chrys-right', name: '菊花·角区', variety: '菊花', color: '#d9a400', start: '2027-10-12', duration: 35, cellStart: 8, cover: 2, fixed: false },
  ],
  offsets: {
    迎春: 2, 二月兰: 3, 连翘: 4, 樱花: 7, 海棠: 6, 碧桃: 5, 虞美人: 8,
    丁香: 9, 蔷薇: 0, 绣球: 10, 木槿: 0, 向日葵: 12, 美女樱: 11,
    一串红: 13, 桂花: 14, 菊花: 10,
  },
}

export const SAMPLES: SamplePlan[] = [sampleA, sampleB]

export function getSample(id: string): SamplePlan {
  return SAMPLES.find((s) => s.id === id) ?? SAMPLES[0]
}
