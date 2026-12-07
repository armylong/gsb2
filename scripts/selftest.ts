/* 物理核心手算复核 + 不变量测试。运行：npm run selftest */
import assert from 'node:assert/strict'
import {
  BOX_PRESETS,
  CAPACITY_ML,
  computeScene,
  findSpillOnset,
  normalizeTheta,
  openEquilibrium,
  polarToTheta,
} from '../src/physics/geometry'
import { HAND_EXAMPLES, checkExample } from '../src/physics/examples'

let passed = 0
function check(name: string, fn: () => void): void {
  try {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (e) {
    console.error(`  ✗ ${name}`)
    throw e
  }
}

console.log('例题核对（含容差）')
for (const ex of HAND_EXAMPLES) {
  check(`${ex.id} 全部核对行通过`, () => {
    const r = checkExample(ex)
    for (const row of r.rows) {
      console.log(`      [${row.ok ? 'PASS' : 'FAIL'}] ${row.label}: 期望 ${row.expected}，实际 ${row.actual}（${row.tolerance}）`)
    }
    assert.ok(r.pass, `${ex.id} 存在超差行`)
  })
}

console.log('密封盒体积守恒（随机角度/水量）')
for (const b of BOX_PRESETS) {
  for (const frac of [0.05, 0.25, 0.5, 0.75, 0.95]) {
    const V0 = CAPACITY_ML(b) * frac
    for (const theta of [-170, -90, -45, -30, -7, 0, 7, 30, 45, 90, 170]) {
      check(`${b.id} V=${V0.toFixed(0)} θ=${theta}`, () => {
        const s = computeScene(b, theta, V0, 'sealed')
        assert.ok(Math.abs(s.V - V0) < 1e-6 * Math.max(1, V0), `V=${s.V} != ${V0}`)
        assert.ok(s.poly.length >= 3)
      })
    }
  }
}

console.log('开口盒溢流规则')
{
  const b = BOX_PRESETS[1] // tall 6x10x5, cap 300
  check('竖直时 180 mL 不流失', () => {
    const s = computeScene(b, 0, 180, 'open')
    assert.ok(Math.abs(s.V - 180) < 1e-6)
    assert.equal(s.spillActive, false)
  })
  check('满盒竖直即贴顶边（spillActive）', () => {
    const s = computeScene(b, 0, 300, 'open')
    assert.ok(s.spillActive)
    assert.ok(Math.abs(s.V - 300) < 1e-6)
  })
  check('θ=30 满盒留存 300-30√3，流失 30√3', () => {
    const eq = openEquilibrium(b, 30)
    const V = eq.Vmax
    assert.ok(Math.abs(V - (300 - 30 * Math.sqrt(3))) < 1e-8, `V=${V}`)
    assert.equal(eq.spillCorner, 'TR')
  })
  check('θ=-30 满盒低沿为 TL', () => {
    const eq = openEquilibrium(b, -30)
    assert.equal(eq.spillCorner, 'TL')
    assert.ok(Math.abs(eq.Vmax - (300 - 30 * Math.sqrt(3))) < 1e-8)
  })
  check('180 mL 向右临界角 ≈ arctan(4/3)=53.130°', () => {
    const a = findSpillOnset(b, 180, 1)
    assert.ok(a !== null)
    assert.ok(Math.abs(a! - (Math.atan(4 / 3) * 180) / Math.PI) < 1e-6, `a=${a}`)
  })
  check('开口转到 180° 持水≈0', () => {
    const eq = openEquilibrium(b, 180)
    assert.ok(eq.Vmax < 1e-6, `Vmax=${eq.Vmax}`)
  })
  check('开口规则：角度增大时 Vmax 单调不增（0..180）', () => {
    let prev = Infinity
    for (let t = 0; t <= 180; t += 2) {
      const v = openEquilibrium(b, t).Vmax
      assert.ok(v <= prev + 1e-9, `t=${t} v=${v} prev=${prev}`)
      prev = v
    }
  })
}

console.log('交点拓扑')
{
  const sq = BOX_PRESETS[0]
  const s45 = computeScene(sq, 45, 500, 'sealed')
  check('方盒半量 45° 恰好两个角点 BL/TR，涉及四条边', () => {
    const corners = s45.topology.cornerIds.sort()
    assert.deepEqual(corners, ['BL', 'TR'])
    assert.equal(s45.topology.distinctEdges.length, 4)
    assert.equal(s45.hits.length, 2)
  })
  const tall = BOX_PRESETS[1]
  const s30 = computeScene(tall, 30, 180, 'sealed')
  check('瘦盒 180mL 30° 两交点都在竖壁：yL=6-√3, yR=6+√3', () => {
    const left = s30.edgeRows.find((r) => r.edge === 'left')!.hits[0]!.readings[0]
    const right = s30.edgeRows.find((r) => r.edge === 'right')!.hits[0]!.readings[0]
    // EdgeReading.alongCm 按 0.001 cm 显示精度取整
    assert.ok(Math.abs(left.alongCm - (6 - Math.sqrt(3))) < 5e-4, `left=${left.alongCm}`)
    assert.ok(Math.abs(right.alongCm - (6 + Math.sqrt(3))) < 5e-4, `right=${right.alongCm}`)
    assert.deepEqual(s30.topology.missingEdges, ['bottom', 'top'])
  })
  const transition = computeScene(tall, (Math.atan(4 / 3) * 180) / Math.PI, 180, 'sealed')
  check('临界角 arctan(4/3) 处液面恰好经过 TR 角点（右壁+顶边）', () => {
    assert.ok(transition.topology.cornerIds.includes('TR'), `corners=${transition.topology.cornerIds}`)
    const tr = transition.hits.find((h) => h.corners.includes('TR'))!
    assert.ok(tr.edges.includes('right') && tr.edges.includes('top'))
  })
  const mid = computeScene(tall, 60, 180, 'sealed')
  check('60°：液面离开右壁与底边，交点在左壁+顶边', () => {
    assert.deepEqual(mid.topology.missingEdges.sort(), ['bottom', 'right'])
    assert.deepEqual(mid.topology.distinctEdges.sort(), ['left', 'top'])
  })
  const steep = computeScene(tall, 80, 180, 'sealed')
  check('80°：液面离开两块竖壁，交点在底边+顶边（水贴满右壁）', () => {
    assert.deepEqual(steep.topology.missingEdges.sort(), ['left', 'right'])
    assert.deepEqual(steep.topology.distinctEdges.sort(), ['bottom', 'top'])
  })
  const leftDir = computeScene(tall, -60, 180, 'sealed')
  check('-60° 对称：交点在右壁+顶边，离开左壁与底边', () => {
    assert.deepEqual(leftDir.topology.missingEdges.sort(), ['bottom', 'left'])
    assert.deepEqual(leftDir.topology.distinctEdges.sort(), ['right', 'top'])
  })
}

console.log('角度/指针换算')
check('polarToTheta 四个正方向', () => {
  assert.ok(Math.abs(polarToTheta(0, -100) - 0) < 1e-9) // 指针在正上方 → theta 0
  assert.ok(Math.abs(polarToTheta(100, 0) - 90) < 1e-9) // 正右 → +90
  assert.ok(Math.abs(polarToTheta(0, 100) - 180) < 1e-9 || Math.abs(Math.abs(polarToTheta(0, 100)) - 180) < 1e-9)
  assert.ok(Math.abs(polarToTheta(-100, 0) + 90) < 1e-9)
  assert.equal(normalizeTheta(365), 5)
  assert.equal(normalizeTheta(-181), 179)
})

console.log(`\n全部通过：${passed} 组检查（含每组内断言）`)
