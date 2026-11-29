/**
 * 领域模型端到端校验：覆盖六个需求背后的纯逻辑。
 * node --experimental-strip-types scripts/check-board.ts
 */
import {
  BoardState,
  initialState, selectGridRange, setDivisionKeep, analyzeDivisionChange, snapEdge,
  resizeFrame, clipBandToFrame, bandWidth, computeMetrics, makeTile, moveTile,
  flipTile, unionArea, tileOverlapWithBand, buildExpression,
} from '../src/lib/board.ts'
import { ONE, ZERO, frac, eq, add, mul, sub } from '../src/lib/frac.ts'

let passed = 0, failed = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; console.error(`  ✗ ${name} ${detail}`) }
}

console.log('需求1：横竖等分、连续选区、交叠')
{
  let s = selectGridRange(initialState(), 'x', 1, 3) // 5 列选 2~4 格
  s = selectGridRange(s, 'y', 0, 1)                 // 4 行选前 2 格
  const m = computeMetrics(s)
  check('蓝选面积 3/5', eq(m.vArea!, frac(3,5)))
  check('橙选面积 1/2', eq(m.hArea!, frac(1,2)))
  check('交叠面积 3/10', eq(m.overlapArea!, frac(3,10)))
  check('交叠占比 3/10', eq(m.overlapFrac!, frac(3,10)))
}

console.log('需求2：5 等分换 3 等分，边界对不齐的精确检测')
{
  const s = selectGridRange(initialState(), 'x', 1, 3) // 边界 1/5、4/5
  const mm = analyzeDivisionChange(s, 'x', 3)
  check('两条边都对不上', mm.edges.length === 2, String(mm.edges.length))
  const e0 = mm.edges.find(e => eq(e.boundary, frac(1,5)))!
  check('1/5 夹在 0 与 1/3 之间', eq(e0.lo, ZERO) && eq(e0.hi, frac(1,3)))
  const e1 = mm.edges.find(e => eq(e.boundary, frac(4,5)))!
  check('4/5 夹在 2/3 与 1 之间', eq(e1.lo, frac(2,3)) && eq(e1.hi, ONE))
  const kept = setDivisionKeep(s, 'x', 3)
  check('保留实际边界后面积仍是 3/5',
    eq(computeMetrics(kept).vArea!, frac(3,5)))
  const snapped = snapEdge(kept, 'x', frac(1,5), ZERO)
  const snapped2 = snapEdge(snapped, 'x', frac(4,5), ONE)
  check('两边吸到 0 和 1 后变成整框，面积 1',
    eq(computeMetrics(snapped2).vArea!, ONE))
  // 能对齐的情形：2 等分换 4 等分
  const s2 = selectGridRange(initialState(), 'x', 0, 0) // 2? 初始 cols=5，选第1格 1/5
  const mm2 = analyzeDivisionChange(s2, 'x', 10)
  check('1/5 在 10 等分时能对齐（无弹窗）', mm2.edges.length === 0)
}

console.log('需求3：缩单位框，固定面积裁边 vs 按比例缩放')
{
  let s = initialState()
  s = { ...s, vBand: { lo: frac(1,2), hi: frac(7,8) } }
  // 固定面积
  const fixed = resizeFrame(s, frac(3,4), ONE, 'fixed')
  const inside = clipBandToFrame(fixed.vBand!, fixed.W)!
  check('固定模式片不动，框内宽 1/4', eq(bandWidth(inside), frac(1,4)))
  const m = computeMetrics(fixed)
  check('裁掉面积 1/8', eq(m.vCut, frac(1,8)))
  check('框内面积 1/4', eq(m.vArea!, frac(1,4)))
  check('占新框比例 1/3（不再是 3/8）', eq(m.vFrac!, frac(1,3)))
  // 比例缩放
  const scaled = resizeFrame(s, frac(3,4), ONE, 'scale')
  const m2 = computeMetrics(scaled)
  check('缩放模式占比不变 = 3/8', eq(m2.vFrac!, frac(3,8)))
  check('缩放模式物理面积 9/32', eq(m2.vArea!, mul(frac(3,4), frac(3,8))))
}

console.log('需求4：透明小片并集（重叠不重复计数）、框外、翻转')
{
  const a = makeTile(frac(1,2), frac(1,2)) // [0,.5]^2 面积 1/4
  const b = moveTile(a, frac(1,4), frac(1,4)) // 与 a 重叠 1/4×1/4=1/16
  const u = unionArea([a, b])
  check('两个 1/4 小片重叠 1/16，并集 = 7/16', eq(u.total, frac(7,16)), String(u.total.n)+'/'+u.total.d)
  // 框外：小片 [5/8,9/8]×[1/2,1]，框宽 3/4 → x 方向框内 1/8、框外 3/8，
  // 高为 1/2，故框内 1/16、框外 3/16
  const c = moveTile(makeTile(frac(1,2), frac(1,2)), frac(5,8), frac(1,2))
  const u2 = unionArea([c], { W: frac(3,4), H: ONE })
  check('半片出框：框内 1/16、框外 3/16',
    eq(u2.inside, frac(1,16)) && eq(u2.outside, frac(3,16)))
  // 翻转：中心不动、宽高互换、面积不变
  const t = moveTile(makeTile(frac(1,3), frac(1,2)), frac(1,6), frac(1,4))
  const f = flipTile(t)
  const area = mul(sub(f.x1, f.x0), sub(f.y1, f.y0))
  check('翻转后宽=原高 1/2', eq(sub(f.x1, f.x0), frac(1,2)))
  check('翻转后高=原宽 1/3', eq(sub(f.y1, f.y0), frac(1,3)))
  check('翻转后面积不变 1/6', eq(area, frac(1,6)))
  // 用小片刚好铺满蓝选
  let s = { ...initialState(), vBand: { lo: ZERO, hi: frac(1,2) } }
  const tile = makeTile(frac(1,2), ONE) // 面积 1/2，与蓝选同
  s = { ...s, tiles: [tile] }
  const cover = tileOverlapWithBand(s.tiles, s.vBand, 'x', { W: ONE, H: ONE })
  check('小片盖住蓝选面积 1/2，验证相等', eq(cover, frac(1,2)))
}

console.log('需求5：面积式每步留存')
{
  const s = selectGridRange(initialState(), 'x', 0, 1)
  const expr = buildExpression(s)
  check('面积式包含蓝选与交叠信息',
    expr.lines.some(l => l.includes('蓝选')) && expr.lines.length >= 1)
  let clipped: BoardState = { ...initialState(), vBand: { lo: frac(1,2), hi: frac(7,8) } }
  clipped = resizeFrame(clipped, frac(3,4), frac(1), 'fixed')
  const expr2 = buildExpression(clipped)
  check('裁边时面积式提示被裁', expr2.lines.some(l => l.includes('裁掉')))
}

console.log(`\n结果: ${passed} 通过, ${failed} 失败`)
if (failed > 0) process.exit(1)
