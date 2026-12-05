// 表达式引擎自测：由 `npm run expr:selftest` 先用 esbuild 把 src/lib/expr.ts 打包到
// node_modules/.cache/expr-selftest.mjs，再用 node 运行本文件。
import assert from 'node:assert/strict'
import { parseExpr, evaluate, breakdown, equivalentRows } from '../node_modules/.cache/expr-selftest.mjs'

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ✓ ${name}`)
  } catch (err) {
    console.error(`  ✗ ${name}`)
    throw err
  }
}

const ctxA = { root: 16, cardFont: 24, innerFont: 24, cardContentWidth: 464 }
const ctxB = { root: 16, cardFont: 20, innerFont: 30, cardContentWidth: 504 }

console.log('解析与求值：')
check('单项 px/rem/em/%', () => {
  assert.equal(evaluate(parseExpr('16px'), 'innerFont', ctxA), 16)
  assert.equal(evaluate(parseExpr('2rem'), 'pad', ctxA), 32)
  assert.equal(evaluate(parseExpr('1em'), 'innerFont', ctxA), 24)
  assert.equal(evaluate(parseExpr('25%'), 'pad', ctxA), 116) // 464 * 0.25
})

check('案例 A 的关键值（2rem=32，2em 留白吃内层 24=48）', () => {
  assert.equal(evaluate(parseExpr('2rem'), 'pad', ctxA), 32)
  assert.equal(evaluate(parseExpr('2em'), 'pad', ctxA), 48)
  assert.equal(evaluate(parseExpr('1em'), 'innerFont', ctxA), 24)
  assert.equal(evaluate(parseExpr('24px'), 'cardFont', ctxA), 24)
})

check('案例 B 的两层字号套娃（1.25em 卡片=20；1.5em 内层=30；2em 留白=60）', () => {
  assert.equal(evaluate(parseExpr('1.25em'), 'cardFont', { ...ctxB, cardFont: 16 }), 20)
  assert.equal(evaluate(parseExpr('1.5em'), 'innerFont', ctxB), 30)
  assert.equal(evaluate(parseExpr('2em'), 'pad', ctxB), 60)
})

check('字号上的 % 看父级字号，留白上的 % 看宽度', () => {
  assert.equal(evaluate(parseExpr('120%'), 'innerFont', ctxB), 24) // 20*1.2
  assert.equal(evaluate(parseExpr('25%'), 'pad', ctxB), 126) // 504*0.25
  assert.equal(evaluate(parseExpr('100%'), 'pad', ctxB), 504)
})

check('一层两项加减（含 calc 包裹、无空格）', () => {
  assert.equal(evaluate(parseExpr('2em + 8px'), 'pad', ctxB), 68)
  assert.equal(evaluate(parseExpr('calc(1rem + 16px)'), 'pad', ctxA), 32)
  assert.equal(evaluate(parseExpr('2em-10px'), 'pad', ctxB), 50)
  assert.equal(parseExpr('2em + 8px').css, 'calc(2em + 8px)')
  assert.equal(parseExpr('calc(2rem - 4px)').css, 'calc(2rem - 4px)')
})

check('解释步骤包含正确基准与跳转 owner', () => {
  const rows = breakdown(parseExpr('2em'), 'pad', ctxB)
  assert.equal(rows[0].basePx, 30)
  assert.equal(rows[0].owner, 'innerFont')
  const remRows = breakdown(parseExpr('2rem'), 'pad', ctxB)
  assert.equal(remRows[0].owner, 'root')
  const pctRows = breakdown(parseExpr('25%'), 'pad', ctxB)
  assert.equal(pctRows[0].owner, 'pageWidth')
  const fontEm = breakdown(parseExpr('1.5em'), 'innerFont', ctxB)
  assert.equal(fontEm[0].owner, 'cardFont')
})

check('非法写法全部拒绝并给出消息', () => {
  for (const bad of ['', '   ', '2', '2xx', 'abc', '2em * 3', 'calc(2em + )', '2em + 3', '(2em)', '2em + 2em + 1px', '-2em']) {
    assert.throws(() => parseExpr(bad), undefined, `应拒绝：${bad}`)
  }
})

check('同值等价写法尺：目标 32 在 root16/inner16/width464 下各行都≈32', () => {
  const ctx = { root: 16, cardFont: 20, innerFont: 16, cardContentWidth: 464 }
  const rows = equivalentRows(32, 'pad', ctx)
  assert.ok(rows.length >= 5)
  for (const r of rows) {
    assert.ok(Math.abs(r.px - 32) < 0.05, `${r.exprText} => ${r.px} 应≈32`)
  }
})

check('等价尺能产出可回填的 calc 两项式', () => {
  const ctx = { root: 16, cardFont: 20, innerFont: 30, cardContentWidth: 504 }
  const rows = equivalentRows(60, 'pad', ctx)
  const calc = rows.find((r) => r.exprText.startsWith('calc('))
  assert.ok(calc, '应有 calc 行')
  assert.ok(Math.abs(calc.px - 60) < 0.05)
})

console.log(`\n表达式引擎自测全部通过：${passed} 组`)
