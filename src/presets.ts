import type { Scenery, SeatConfig, Target } from './types'

export interface Preset {
  id: string
  name: string
  description: string
  seatConfig: SeatConfig
  sceneries: Scenery[]
  targets: Target[]
}

const lowTarget: Target = { id: 't-low', name: '低位目标·台口地面', kind: 'low', x: 5, y: 5.4, z: 0.25 }
const highTarget: Target = { id: 't-high', name: '高位目标·天幕高点', kind: 'high', x: 5, y: 1.0, z: 2.4 }

/** 预设一: 前板(台口平台)挡部分座位的低位目标, 后板(中景高片)挡前排的高位目标 */
export const presetA: Preset = {
  id: 'preset-a',
  name: '前后板都可能挡',
  description: '台口矮平台挡住中间座位看低位目标; 中景高片挡住前排看高位目标。前后两块板各自都有遮挡。',
  seatConfig: {
    rows: 4,
    perRow: 7,
    seatSpacing: 0.9,
    rowSpacing: 1.0,
    firstRowGap: 1.2,
    riserStep: 0.18,
    baseFloorZ: 0,
    eyeAboveFloor: 1.15,
    centerX: 5,
  },
  sceneries: [
    { id: 'sc-a1', name: '台口平台(前板)', x: 2.0, y: 5.5, w: 2.6, d: 0.4, h: 0.95, color: '#c98a4b' },
    { id: 'sc-a2', name: '中景高片(后板)', x: 2.2, y: 1.9, w: 5.6, d: 0.3, h: 2.28, color: '#7d6b8f' },
  ],
  targets: [{ ...lowTarget }, { ...highTarget }],
}

/** 预设二: 台阶较陡, 台口矮箱只挡第一排的低位目标, 高位目标全场可见 */
export const presetB: Preset = {
  id: 'preset-b',
  name: '只挡前排低位目标',
  description: '观众席是抬得很陡的楼座, 台口一只矮箱只挡住第一排看低位目标; 后排从箱顶越过, 高位目标全场可见。',
  seatConfig: {
    rows: 4,
    perRow: 7,
    seatSpacing: 0.9,
    rowSpacing: 1.0,
    firstRowGap: 1.2,
    riserStep: 0.8,
    baseFloorZ: 0,
    eyeAboveFloor: 1.15,
    centerX: 5,
  },
  sceneries: [
    { id: 'sc-b1', name: '台口矮箱', x: 3.6, y: 5.7, w: 2.8, d: 0.3, h: 0.42, color: '#5f8f6b' },
  ],
  targets: [{ ...lowTarget }, { ...highTarget }],
}

export const presets: Preset[] = [presetA, presetB]
