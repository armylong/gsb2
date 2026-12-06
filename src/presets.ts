// 预制单元：几种用简单线条和色块编出的花样
// 单元坐标系固定 0..200；落在边上的点决定拼接后接缝能否对上
import type { Pt, Shape, UnitDef } from './types'

export const UNIT_SIZE = 200

let n = 0
const sid = () => `s${++n}`

function line(points: Pt[], stroke = '#2f3a45', width = 3): Shape {
  return { id: sid(), points, closed: false, stroke, strokeWidth: width, fill: null }
}
function block(points: Pt[], fill: string, stroke = '#2f3a45', width = 2): Shape {
  return { id: sid(), points, closed: true, stroke, strokeWidth: width, fill }
}

/** 规则八边形，当圆用 */
function octagon(cx: number, cy: number, r: number): Pt[] {
  const pts: Pt[] = []
  for (let i = 0; i < 8; i++) {
    const a = (Math.PI / 4) * i + Math.PI / 8
    pts.push({ x: Math.round(cx + r * Math.cos(a)), y: Math.round(cy + r * Math.sin(a)) })
  }
  return pts
}

/** 1) 基础单元：不碰边的内部花样 + 一眼能看出朝向的角标 */
function basicUnit(): UnitDef {
  return {
    size: UNIT_SIZE,
    markerColor: '#e85d3f',
    shapes: [
      // 左上角直角三角标：翻面后位置/方向立刻可辨
      block(
        [
          { x: 14, y: 14 },
          { x: 56, y: 14 },
          { x: 14, y: 56 },
        ],
        '#e85d3f',
      ),
      // 右侧箭头折线，同样服务于朝向识别
      line([
        { x: 150, y: 44 },
        { x: 180, y: 62 },
        { x: 150, y: 80 },
      ]),
      line([
        { x: 180, y: 62 },
        { x: 180, y: 148 },
      ]),
      // 中央色块
      block(octagon(100, 116, 34), '#3d7eae'),
      // 内部波浪线
      line([
        { x: 30, y: 172 },
        { x: 70, y: 152 },
        { x: 110, y: 172 },
        { x: 150, y: 152 },
        { x: 182, y: 168 },
      ]),
    ],
  }
}

/** 2) 对得上：横纵条带贯穿对边 + 角落块，四条边都能接上 */
function seamedUnit(): UnitDef {
  return {
    size: UNIT_SIZE,
    markerColor: '#e85d3f',
    shapes: [
      // 横条：左右边同高度各两个端点
      block(
        [
          { x: 0, y: 60 },
          { x: UNIT_SIZE, y: 60 },
          { x: UNIT_SIZE, y: 92 },
          { x: 0, y: 92 },
        ],
        '#3d7eae',
      ),
      // 竖条：上下边同 x 各两个端点
      block(
        [
          { x: 120, y: 0 },
          { x: 150, y: 0 },
          { x: 150, y: UNIT_SIZE },
          { x: 120, y: UNIT_SIZE },
        ],
        '#5aa469',
      ),
      // 角落花：角点 (0,0) 由四片在角落重复；左右边一对 y=140 内部点、
      // 上下边一对 x=140 内部点，全部跨缝成对，拼接后在四个接缝处对穿
      block(
        [
          { x: 0, y: 0 },
          { x: 140, y: 0 },
          { x: UNIT_SIZE, y: 140 },
          { x: UNIT_SIZE, y: UNIT_SIZE },
          { x: 140, y: UNIT_SIZE },
          { x: 0, y: 140 },
        ],
        '#e85d3f',
      ),
      // 内部朝向小折线
      line([
        { x: 44, y: 150 },
        { x: 74, y: 124 },
        { x: 104, y: 150 },
      ]),
    ],
  }
}

/** 3) 漏接与对上并存：同一单元里既有错位断缝，也有能接上的边 */
function mismatchUnit(): UnitDef {
  return {
    size: UNIT_SIZE,
    markerColor: '#e8a13f',
    shapes: [
      // 漏接·横：左边端点 y=50，右边端点 y=90，拼缝处错开 40
      line([
        { x: 0, y: 50 },
        { x: 50, y: 72 },
        { x: 92, y: 56 },
      ]),
      line([
        { x: 108, y: 104 },
        { x: 158, y: 94 },
        { x: UNIT_SIZE, y: 90 },
      ]),
      // 漏接·竖：上边端点 x=60，下边端点 x=140
      line([
        { x: 60, y: 0 },
        { x: 82, y: 42 },
      ]),
      line([
        { x: 122, y: 164 },
        { x: 140, y: UNIT_SIZE },
      ]),
      // 对上·横：左右边端点都在 y=150
      line([
        { x: 0, y: 150 },
        { x: 42, y: 128 },
        { x: 82, y: 144 },
      ]),
      line([
        { x: 118, y: 144 },
        { x: 158, y: 128 },
        { x: UNIT_SIZE, y: 150 },
      ]),
      // 内部角标（不贴边），翻面仍可辨认
      block(
        [
          { x: 150, y: 22 },
          { x: 186, y: 22 },
          { x: 186, y: 58 },
        ],
        '#e8a13f',
      ),
    ],
  }
}

/** 4) 跨边形状：半个形状从左边出、同高度从右边进，拼缝处合成完整形状 */
function crossEdgeUnit(): UnitDef {
  // 半圆：跨左边，直边在前（贴边压边段），弧在邻片完成
  const leftArc: Pt[] = []
  for (let i = 0; i <= 12; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / 12
    leftArc.push({ x: Math.round(36 + 36 * Math.cos(a)), y: Math.round(100 + 36 * Math.sin(a)) })
  }
  // 点列重排：直边两端 (0,64)->(0,136) 作为首段，保证压边段先注册
  const leftHalf: Pt[] = [{ x: 0, y: 64 }, ...leftArc, { x: 0, y: 136 }]
  // 半圆：跨右边，与左半圆同高度（y=64..136），拼缝两半圆对成一个圆
  const rightArc: Pt[] = []
  for (let i = 0; i <= 12; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / 12
    rightArc.push({ x: Math.round(UNIT_SIZE - 36 + 36 * Math.cos(a)), y: Math.round(100 + 36 * Math.sin(a)) })
  }
  const rightHalf: Pt[] = [{ x: UNIT_SIZE, y: 136 }, ...rightArc, { x: UNIT_SIZE, y: 64 }]
  return {
    size: UNIT_SIZE,
    markerColor: '#7a5cc0',
    shapes: [
      block(leftHalf, '#7a5cc0'),
      block(rightHalf, '#3d7eae'),
      // 上下边也跨一对：两条短线在上边 x=70 与下边 x=70
      line([
        { x: 70, y: 0 },
        { x: 70, y: 30 },
        { x: 96, y: 44 },
      ]),
      line([
        { x: 96, y: 156 },
        { x: 70, y: 170 },
        { x: 70, y: UNIT_SIZE },
      ]),
      // 朝向角标（不贴边）
      block(
        [
          { x: 158, y: 24 },
          { x: 188, y: 24 },
          { x: 158, y: 54 },
        ],
        '#e8a13f',
      ),
    ],
  }
}

export interface Preset {
  id: string
  name: string
  desc: string
  build: () => UnitDef
}

export const PRESETS: Preset[] = [
  { id: 'basic', name: '基础单元', desc: '内部花样 + 朝向角标，边不上花', build: basicUnit },
  { id: 'seamed', name: '对得上', desc: '条带贯穿对边，角落花四角重复', build: seamedUnit },
  { id: 'mismatch', name: '漏接/对上', desc: '一组错位断缝与一组对齐接缝并存', build: mismatchUnit },
  { id: 'crossedge', name: '跨边形状', desc: '半圆从一边出、对边同高度进，拼缝合成整圆', build: crossEdgeUnit },
]

export function buildPreset(id: string): UnitDef {
  n = 0
  return (PRESETS.find((p) => p.id === id) ?? PRESETS[0]).build()
}
