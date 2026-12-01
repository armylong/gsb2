// 内置教学示例：全部为假数字，仅用于课堂讲解温程推算。
// 示例一：跨午夜慢烧，含两个带「等待余量」的钟面锚点。
// 示例二：固定时刻打架——前段被改长后越过 21:30 固定保温时刻（初始即带冲突）。

import type { Plan } from '../types'

export function exampleCrossMidnight(): Plan {
  return {
    id: 'A',
    name: '示例一 · 跨午夜慢烧',
    startClockMin: 19 * 60, // 19:00 开窑
    startTemp: 20,
    segments: [
      {
        id: 'a1',
        label: '烘干起步',
        kind: 'heat',
        targetTemp: 120,
        timingMode: 'duration',
        minutes: 25,
        rate: 5,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'a2',
        label: '低温排湿',
        kind: 'hold',
        targetTemp: 120,
        timingMode: 'duration',
        minutes: 15,
        rate: 0,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'a3',
        label: '缓慢升温',
        kind: 'heat',
        targetTemp: 500,
        timingMode: 'rate',
        minutes: 0,
        rate: 2.0, // 380℃ / 2℃每分 = 190 分钟
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'a4',
        label: '中温保温',
        kind: 'hold',
        targetTemp: 500,
        timingMode: 'duration',
        minutes: 30,
        rate: 0,
        anchorMode: 'clock',
        clockMin: 23 * 60 + 30, // 当天 23:30 准点开始（前段约 22:50 完成，留 40 分余量）
      },
      {
        id: 'a5',
        label: '高温爬升',
        kind: 'heat',
        targetTemp: 950,
        timingMode: 'rate',
        minutes: 0,
        rate: 1.5, // 450℃ / 1.5 = 300 分钟，跨过零点
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'a6',
        label: '高温保温',
        kind: 'hold',
        targetTemp: 950,
        timingMode: 'duration',
        minutes: 45,
        rate: 0,
        anchorMode: 'clock',
        clockMin: 24 * 60 + 5 * 60 + 30, // 次日 05:30（= 1770 分钟）；前段约 05:00 完成，留 30 分余量
      },
      {
        id: 'a7',
        label: '自然冷却',
        kind: 'cool',
        targetTemp: 120,
        timingMode: 'rate',
        minutes: 0,
        rate: 2.5, // 830℃ / 2.5 ≈ 332 分钟，次日上午结束
        anchorMode: 'relative',
        clockMin: 0,
      },
    ],
  }
}

export function exampleConflict(): Plan {
  return {
    id: 'B',
    name: '示例二 · 21:30 固定保温冲突',
    startClockMin: 20 * 60, // 20:00 开窑
    startTemp: 20,
    segments: [
      {
        id: 'b1',
        label: '预热升温',
        kind: 'heat',
        targetTemp: 200,
        timingMode: 'duration',
        minutes: 20,
        rate: 10,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'b2',
        label: '排湿保温',
        kind: 'hold',
        targetTemp: 200,
        timingMode: 'duration',
        minutes: 15,
        rate: 0,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        // 这段原本填 55 分钟时恰好 21:30 到点；被改成 75 分钟后越过固定时刻。
        id: 'b3',
        label: '升至烧成温度',
        kind: 'heat',
        targetTemp: 700,
        timingMode: 'duration',
        minutes: 75,
        rate: 9,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'b4',
        label: '定点保温',
        kind: 'hold',
        targetTemp: 700,
        timingMode: 'duration',
        minutes: 20,
        rate: 0,
        anchorMode: 'clock',
        clockMin: 21 * 60 + 30, // 21:30 必须开始 —— 当前会被 b3 顶到 21:50
      },
      {
        id: 'b5',
        label: '高温段',
        kind: 'heat',
        targetTemp: 1180,
        timingMode: 'duration',
        minutes: 70,
        rate: 7,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'b6',
        label: '终温保温',
        kind: 'hold',
        targetTemp: 1180,
        timingMode: 'duration',
        minutes: 30,
        rate: 0,
        anchorMode: 'relative',
        clockMin: 0,
      },
      {
        id: 'b7',
        label: '受控冷却',
        kind: 'cool',
        targetTemp: 150,
        timingMode: 'rate',
        minutes: 0,
        rate: 3.0, // 1030℃ / 3 ≈ 343 分钟，次日清晨结束
        anchorMode: 'relative',
        clockMin: 0,
      },
    ],
  }
}

export type ExampleKind = 'cross' | 'conflict'

export function exampleByKind(kind: ExampleKind): Plan {
  return kind === 'cross' ? exampleCrossMidnight() : exampleConflict()
}
