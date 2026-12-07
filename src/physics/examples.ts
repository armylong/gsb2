// 两例可手算的特定角度例题 + 自动核对（容差）。
// 所有预期值都由解析式手工推出，selftest 脚本会独立复核。

import {
  BOX_PRESETS,
  computeScene,
  type EdgeId,
  type Mode,
} from './geometry'

export interface ExpectedHit {
  edge: EdgeId
  /** 交点沿该边的刻度 cm */
  cm: number
  /** 竖边标定体积 mL（横边可省略） */
  ml?: number
  corner?: string
}

export interface HandExample {
  id: string
  title: string
  presetId: string
  mode: Mode
  pourMl: number
  /** 目标姿态角（带符号：正=向右倾） */
  thetaDeg: number
  /** 旋转方向说明 */
  directionText: string
  /** 手算推导（页面上展示） */
  derivation: string[]
  /** 容差 */
  tolCm: number
  tolMl: number
  expected: {
    V: number
    lost: number
    hits: ExpectedHit[]
    spillCorner?: string
  }
}

  // 两例数值核对用

export const HAND_EXAMPLES: HandExample[] = [
  {
    id: 'ex1-diagonal-45',
    title: '例题一 · 半盒 45°：液面成对角线',
    presetId: 'square',
    mode: 'sealed',
    pourMl: 500,
    thetaDeg: 45,
    directionText: '密闭盒，向右倾斜 45°',
    derivation: [
      '盒尺寸 W=H=10 cm、深 D=10 cm，截面积 100 cm²，注入 500 mL ⇒ 竖直水位 h₀=5 cm，截面积 A₀=50 cm²（恰半盒）。',
      'θ=45° 时 q=(y−x)/√2，液面 q=L。四个角的 q 值：BL=0、BR=−10/√2、TL=+10/√2、TR=0。',
      '面积守恒要求水面把矩形分成相等两半，对称地 L=0，即液面直线 y=x，正好经过左下角 BL 与右上角 TR。',
      '所以左壁交点就是 BL：刻度 0.00 cm（标定 0 mL）；右壁交点就是 TR：刻度 10.00 cm（标定 1000 mL）。',
      '两读数平均 5.00 cm，乘以 W·D=100 mL/cm 得 500 mL，与真实体积一致；但单独读任一边都差很远。',
    ],
    tolCm: 0.05,
    tolMl: 5,
    expected: {
      V: 500,
      lost: 0,
      hits: [
        { edge: 'left', cm: 0, ml: 0, corner: 'BL' },
        { edge: 'bottom', cm: 0, corner: 'BL' },
        { edge: 'right', cm: 10, ml: 1000, corner: 'TR' },
        { edge: 'top', cm: 10, corner: 'TR' },
      ],
    },
  },

  // 例 2：瘦高盒（W=6,H=10,D=5，每 cm 壁高 = 30 mL），开口，注满 300 mL，
  // 向右转 30°。开口顶边的最低角是 TR；液面过 TR，斜率 tan30=1/√3。
  //   左壁交点高度 y_L = H − W·tan30 = 10 − 6/√3 = 10 − 2√3 ≈ 6.536 cm
  //   流失部分是右上角直角三角形：水平腿 W=6，竖直腿 W·tan30=2√3
  //   流失截面积 = ½·6·2√3 = 6√3 cm² ⇒ 流失体积 = 5·6√3 = 30√3 ≈ 51.96 mL
  //   留存 V = 300 − 30√3 ≈ 248.04 mL
  //   左壁标定读数 = 30·(10−2√3) = 300 − 60√3 ≈ 196.08 mL；右壁交点在 TR = 10.00 cm / 300 mL
  {
    id: 'ex2-open-spill-30',
    title: '例题二 · 开口满盒 30°：三角形溢流',
    presetId: 'tall',
    mode: 'open',
    pourMl: 300,
    thetaDeg: 30,
    directionText: '开口盒（顶边敞开），注满后向右倾斜 30°',
    derivation: [
      '盒尺寸 W=6、H=10 cm、深 D=5 cm，满盒 6×10×5=300 mL；壁面每 1 cm 刻度对应 W·D=30 mL。',
      '向右倾 θ=30° 时，开口顶边的最低沿是右上角 TR，液面必须经过 TR（否则水还能留在盒内）。',
      '液面在盒坐标中斜率为 tan30°=1/√3，故左壁交点高度 y_L = H − W·tan30 = 10 − 6/√3 = 10 − 2√3 ≈ 6.54 cm。',
      '从开口流失的水体是右上角的直角三棱柱（截面为三角形）：两腿为 6 cm 与 2√3 cm，截面 ½·6·2√3=6√3 cm²。',
      `累计流失 = D·6√3 = 30√3 ≈ ${(30 * Math.sqrt(3)).toFixed(2)} mL；留存 = 300 − 30√3 ≈ ${(300 - 30 * Math.sqrt(3)).toFixed(2)} mL。`,
      '左壁刻度读数 6.54 cm（标定约 196.08 mL），右壁交点恰在 TR 的 10.00 cm（300 mL 满刻度）——读数不能直接当水量。',
    ],
    tolCm: 0.05,
    tolMl: 1,
    expected: {
      V: 300 - 30 * Math.sqrt(3),
      lost: 30 * Math.sqrt(3),
      spillCorner: 'TR',
      hits: [
        { edge: 'left', cm: 10 - 2 * Math.sqrt(3), ml: 30 * (10 - 2 * Math.sqrt(3)) },
        { edge: 'right', cm: 10, ml: 300, corner: 'TR' },
        { edge: 'top', cm: 6, corner: 'TR' },
      ],
    },
  },
]

export interface CheckRow {
  label: string
  expected: string
  actual: string
  ok: boolean
  tolerance: string
}

export interface ExampleCheck {
  exampleId: string
  pass: boolean
  rows: CheckRow[]
}

function fmt(n: number, digits = 2): string {
  return n.toFixed(digits)
}

/** 用纯物理模型核对某例题的目标姿态（不依赖 store，便于测试） */
export function checkExample(ex: HandExample): ExampleCheck {
  const preset = BOX_PRESETS.find((p) => p.id === ex.presetId)!
  // 模拟 store 的开口 reconcile：从注入量出发，在目标角做一次平衡
  let V = ex.pourMl
  let lost = 0
  if (ex.mode === 'open') {
    const scene0 = computeScene(preset, ex.thetaDeg, V, 'open')
    const vmax = scene0.VmaxOpen
    if (V > vmax) {
      lost = V - vmax
      V = vmax
    }
  }
  const scene = computeScene(preset, ex.thetaDeg, V, ex.mode)
  const rows: CheckRow[] = []

  const volOk = Math.abs(scene.V - ex.expected.V) <= ex.tolMl
  rows.push({
    label: '盒内实际体积 V',
    expected: `${fmt(ex.expected.V, 2)} mL`,
    actual: `${fmt(scene.V, 2)} mL`,
    ok: volOk,
    tolerance: `±${ex.tolMl} mL`,
  })
  const lostOk = Math.abs(lost - ex.expected.lost) <= ex.tolMl
  rows.push({
    label: '累计流失量',
    expected: `${fmt(ex.expected.lost, 2)} mL`,
    actual: `${fmt(lost, 2)} mL`,
    ok: lostOk,
    tolerance: `±${ex.tolMl} mL`,
  })

  for (const want of ex.expected.hits) {
    const row = scene.edgeRows.find((r) => r.edge === want.edge)
    const hit = row?.hits[0]
    const got = hit?.readings.find((r) => r.edge === want.edge)
    const label = `${want.edge === 'left' ? '左壁' : want.edge === 'right' ? '右壁' : want.edge === 'bottom' ? '底边' : '顶边'}交点刻度${want.corner ? `（${want.corner}）` : ''}`
    if (!got) {
      rows.push({ label, expected: `${fmt(want.cm)} cm`, actual: '无交点', ok: false, tolerance: `±${ex.tolCm} cm` })
      continue
    }
    const cmOk = Math.abs(got.alongCm - want.cm) <= ex.tolCm
    rows.push({
      label,
      expected: `${fmt(want.cm)} cm`,
      actual: `${fmt(got.alongCm)} cm`,
      ok: cmOk,
      tolerance: `±${ex.tolCm} cm`,
    })
    if (want.ml !== undefined) {
      const mlOk = Math.abs(got.volumeMl - want.ml) <= ex.tolMl * 10
      rows.push({
        label: `${label} · 标定体积`,
        expected: `${fmt(want.ml)} mL`,
        actual: `${fmt(got.volumeMl)} mL`,
        ok: mlOk,
        tolerance: `±${ex.tolMl * 10} mL`,
      })
    }
  }

  if (ex.expected.spillCorner) {
    const ok = scene.spillCorner === ex.expected.spillCorner
    rows.push({
      label: '溢流起始角点',
      expected: ex.expected.spillCorner,
      actual: scene.spillCorner ?? '无',
      ok,
      tolerance: '位置一致',
    })
  }

  return { exampleId: ex.id, pass: rows.every((r) => r.ok), rows }
}
