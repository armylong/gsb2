/**
 * 纯逻辑校验（不依赖浏览器）：node --experimental-strip-types scripts/check-frac.ts
 * 重点验证精确分数不会把不同的量算成一样。
 */
import {
  ONE, ZERO, frac, reduce, add, sub, mul, div, eq, cmp, snap, fmt, fmtEq, gcd, lcm,
  max as fmax, min as fmin,
} from '../src/lib/frac.ts'

let passed = 0
let failed = 0
function check(name: string, cond: boolean, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; console.error(`  ✗ ${name} ${detail}`) }
}

console.log('分数四则运算')
check('1/2 + 1/3 = 5/6', eq(add(frac(1,2), frac(1,3)), frac(5,6)))
check('2/3 - 1/2 = 1/6', eq(sub(frac(2,3), frac(1,2)), frac(1,6)))
check('3/4 × 2/5 = 3/10', eq(mul(frac(3,4), frac(2,5)), frac(3,10)))
check('2/3 ÷ 4/5 = 5/6', eq(div(frac(2,3), frac(4,5)), frac(5,6)))
check('约分 6/15 = 2/5', eq(reduce(frac(6,15)), frac(2,5)))
check('gcd(12,18)=6', gcd(12,18) === 6)
check('lcm(4,6)=12', lcm(4,6) === 12)
check('零', isEq(reduce(frac(0,7)), ZERO))
check('单位 1', eq(ONE, frac(1)))
check('cmp 1/3 < 2/5', cmp(frac(1,3), frac(2,5)) < 0)

console.log('关键教学场景：1/3 与 2/5 必须能区分（0.33≈0.4 的陷阱）')
check('1/3 ≠ 2/5', !eq(frac(1,3), frac(2,5)))
check('2/5 - 1/3 = 1/15（精确差）', eq(sub(frac(2,5), frac(1,3)), frac(1,15)))
check('2/3 × 3/5 = 2/5（交叠面积）', eq(mul(frac(2,3), frac(3,5)), frac(2,5)))

console.log('缩单位裁边场景（单位宽 3/4，选区 [1/2, 7/8]）')
{
  const W = frac(3,4)
  const x0 = frac(1,2), x1 = frac(7,8)
  const lo = fmax(x0, ZERO)
  const hi = cmp(x1, W) > 0 ? W : x1
  const kept = sub(hi, lo) // 3/4 - 1/2 = 1/4
  const cut = sub(x1, W)   // 7/8 - 3/4 = 1/8
  check('保留宽度 1/4', eq(kept, frac(1,4)), fmt(kept))
  check('裁掉宽度 1/8', eq(cut, frac(1,8)), fmt(cut))
  check('保留 + 裁掉 = 原宽 3/8', eq(add(kept, cut), sub(x1, x0)))
  check('占新单位比例 = 1/3', eq(div(kept, W), frac(1,3)))
  check('占旧单位比例 = 3/8 ≠ 1/3（同样一片，比例变了）',
    eq(div(sub(x1,x0), ONE), frac(3,8)) && !eq(frac(3,8), frac(1,3)))
}

console.log('吸附')
check('snap 0.333… 到 1/60 网格 = 20/60 = 1/3', eq(snap(frac(1,3), 60), frac(1,3)))
check('snap 7/11 ≈ 0.63636 -> 38/60', eq(snap(frac(7,11), 60), reduce(frac(38,60))))

console.log('显示')
check('fmt 0', fmt(ZERO) === '0')
check('fmt 整数', fmt(frac(4,2)) === '2')
check('fmtEq 显示等值分数', fmtEq(reduce(frac(12,30))) === '2/5')
check('fmtEq 未约分输入显示未约 = 约分', fmtEq(frac(6,15)) === '6/15 = 2/5')

function isEq(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b) }

console.log(`\n结果: ${passed} 通过, ${failed} 失败`)
if (failed > 0) process.exit(1)
