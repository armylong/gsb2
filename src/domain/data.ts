import type { BikeSetup } from './types'

/**
 * 齿数、轮周(轮径×π)都是编好的教学值。
 * chainline 指该盘片/飞轮片中心线到车架中线的距离(mm), 差值即链条横向偏移。
 * 飞轮片按齿数由小到大排列, chainline 由外到内递减。
 */
export const SETUPS: BikeSetup[] = [
  {
    id: 'commuter',
    name: '通勤车 A',
    blurb: '2×9 紧凑齿比, 双盘靠内, 大盘带大飞时链条会拧',
    chainrings: [
      { id: 'A34', teeth: 34, chainlineMm: 43.5 },
      { id: 'A50', teeth: 50, chainlineMm: 47.5 },
    ],
    cogs: [
      { teeth: 11, chainlineMm: 51.0 },
      { teeth: 12, chainlineMm: 49.0 },
      { teeth: 13, chainlineMm: 47.0 },
      { teeth: 14, chainlineMm: 45.0 },
      { teeth: 16, chainlineMm: 43.0 },
      { teeth: 18, chainlineMm: 41.0 },
      { teeth: 21, chainlineMm: 39.0 },
      { teeth: 24, chainlineMm: 37.0 },
      { teeth: 28, chainlineMm: 35.0 },
    ],
    wheelCircumferenceMm: 2155,
    chainlineLimitMm: 7,
    cassetteSpacingMm: 2,
    teachingTags: ['双盘补偿换档', '大盘×大飞受限'],
    shiftDemo: {
      crossing: { from: { ringIndex: 1, cogIndex: 3 }, to: { ringIndex: 0, cogIndex: 8 } },
      safe: { from: { ringIndex: 1, cogIndex: 3 }, to: { ringIndex: 0, cogIndex: 4 } },
    },
  },
  {
    id: 'gravel',
    name: '越野车 B',
    blurb: '1×11 大跨度飞轮, 单盘没有前拨补偿, 跳档幅度大',
    chainrings: [{ id: 'B32', teeth: 32, chainlineMm: 39.5 }],
    cogs: [
      { teeth: 10, chainlineMm: 52.0 },
      { teeth: 12, chainlineMm: 50.0 },
      { teeth: 14, chainlineMm: 47.5 },
      { teeth: 16, chainlineMm: 45.0 },
      { teeth: 18, chainlineMm: 42.5 },
      { teeth: 20, chainlineMm: 40.0 },
      { teeth: 23, chainlineMm: 37.5 },
      { teeth: 26, chainlineMm: 34.5 },
      { teeth: 30, chainlineMm: 32.0 },
      { teeth: 36, chainlineMm: 29.5 },
      { teeth: 46, chainlineMm: 27.0 },
    ],
    wheelCircumferenceMm: 2130,
    chainlineLimitMm: 12,
    cassetteSpacingMm: 2.5,
    teachingTags: ['单盘大跨度跳档', '大飞轮爬坡'],
    shiftDemo: {
      crossing: { from: { ringIndex: 0, cogIndex: 5 }, to: { ringIndex: 0, cogIndex: 0 } },
      safe: { from: { ringIndex: 0, cogIndex: 4 }, to: { ringIndex: 0, cogIndex: 8 } },
    },
  },
  {
    id: 'classic',
    name: '教学老车 C',
    blurb: '3×8 三盘重叠齿比, 同速有三组不同盘片/飞轮可接上',
    chainrings: [
      { id: 'C28', teeth: 28, chainlineMm: 41.0 },
      { id: 'C38', teeth: 38, chainlineMm: 44.5 },
      { id: 'C48', teeth: 48, chainlineMm: 48.0 },
    ],
    cogs: [
      { teeth: 11, chainlineMm: 51.0 },
      { teeth: 13, chainlineMm: 49.5 },
      { teeth: 14, chainlineMm: 48.0 },
      { teeth: 16, chainlineMm: 46.5 },
      { teeth: 19, chainlineMm: 44.5 },
      { teeth: 21, chainlineMm: 43.0 },
      { teeth: 24, chainlineMm: 41.0 },
      { teeth: 28, chainlineMm: 37.5 },
    ],
    wheelCircumferenceMm: 2070,
    chainlineLimitMm: 7,
    cassetteSpacingMm: 2,
    teachingTags: ['同传动比重叠(2.00)', '三盘重叠齿比', '大跨度前拨换档'],
    shiftDemo: {
      crossing: { from: { ringIndex: 2, cogIndex: 0 }, to: { ringIndex: 0, cogIndex: 7 } },
      safe: { from: { ringIndex: 2, cogIndex: 6 }, to: { ringIndex: 0, cogIndex: 3 } },
    },
  },
]

export const setupById = (id: string): BikeSetup =>
  SETUPS.find((s) => s.id === id) ?? SETUPS[0]
