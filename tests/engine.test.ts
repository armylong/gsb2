// 引擎冒烟测试：纯函数 + 假量字，不依赖 DOM。运行：npm test
import assert from 'node:assert/strict'
import { tokenize } from '../src/engine/tokenize.ts'
import { layout, criticalWidth } from '../src/engine/layout.ts'
import { linesToSource } from '../src/engine/copy.ts'
import { firstPushed } from '../src/engine/compare.ts'
import type { MeasureFn, WordToken } from '../src/engine/types.ts'

// 假量字：普通字符 10px，空格 6px，连字符 8px
const measure: MeasureFn = (text) => {
  let w = 0
  for (const ch of text) w += ch === ' ' ? 6 : ch === '-' ? 8 : 10
  return w
}

let passed = 0
function check(name: string, fn: () => void): void {
  fn()
  passed++
  console.log(`✓ ${name}`)
}

const wordsOf = (src: string, ov = {}): WordToken[] =>
  tokenize(src, ov).filter((t): t is WordToken => t.kind === 'word')

check('字典软断点被识别', () => {
  const w = wordsOf('hyphenation again').find((t) => t.text === 'hyphenation')!
  assert.ok(w.breaks.length >= 2)
  assert.deepEqual(
    w.breaks.map((b) => b.origin),
    ['dictionary', 'dictionary'],
  )
})

check('硬连字符词在连字符后产生 hard 断点', () => {
  const w = wordsOf('well-known fact').find((t) => t.text === 'well-known')!
  assert.equal(w.breaks.length, 1)
  assert.equal(w.breaks[0].hard, true)
  assert.equal(w.breaks[0].index, 5)
})

check('编号整段不可断，前导括号不再被拆开', () => {
  const ws = wordsOf('Rule (3) and §12 and No. 7')
  const texts = ws.map((w) => w.text)
  assert.ok(texts.includes('(3)'))
  assert.ok(texts.includes('§12'))
  const paren = ws.find((w) => w.text === '(3)')!
  assert.equal(paren.unbreakable, true)
  assert.equal(paren.breaks.length, 0)
  // No. 是粘连引导词，7 与其在排版时同组
  const label = ws.find((w) => w.text === 'No.')!
  assert.equal(label.glueAfter, true)
  assert.equal(label.unbreakable, true)
})

check('窄栏触发软断点并加临时连字符', () => {
  const ts = tokenize('hyphenation')
  const r = layout(ts, 52, 16, measure) // hy- / phen- / ation 三段
  const hyphFrags = r.lines.flatMap((l) => l.fragments).filter((f) => f.hyphen === 'soft')
  assert.ok(hyphFrags.length >= 1)
  assert.ok(hyphFrags.every((f) => f.text.endsWith('-')))
  assert.equal(r.overflowCount, 0)
})

check('无合法断点且空行也放不下时才整段溢出', () => {
  const ts = tokenize('§12345678901234567890')
  const r = layout(ts, 60, 16, measure)
  assert.ok(r.overflowCount >= 1)
  assert.ok(r.lines.flatMap((l) => l.fragments).some((f) => f.overflow))
})

check('放不进当前行的普通词整词移到下一行，不算溢出', () => {
  const ts = tokenize('one toolongword')
  const r = layout(ts, 120, 16, measure) // 词宽 110：空行放得下，跟在 one 后面放不下
  assert.equal(r.overflowCount, 0)
  assert.equal(r.lines.length, 2)
  assert.equal(r.lines[1].fragments.map((f) => f.text).join(''), 'toolongword')
})

check('粘连编号不会在 No. 与数字之间断开', () => {
  const ts = tokenize('word word No. 7 tail')
  const r = layout(ts, 52, 16, measure)
  const joined = r.lines.map((l) => l.fragments.map((f) => f.text).join(''))
  assert.ok(joined.some((s) => s.includes('No. 7')))
})

check('复制还原去除临时连字符、保留硬连字符', () => {
  const src = 'A well-known hyphenation test'
  const r = layout(tokenize(src), 60, 16, measure)
  assert.equal(linesToSource(r.lines), src)
})

check('段落分隔在复制时还原为空行', () => {
  const src = 'First paragraph here.\n\nSecond paragraph follows.'
  const r = layout(tokenize(src), 200, 16, measure)
  const restored = linesToSource(r.lines)
  assert.ok(restored.includes('\n\n'))
  assert.equal(restored, src)
})

check('单次出现覆盖不影响同形词的其他出现', () => {
  const src = 'demonstration and demonstration'
  const ws0 = wordsOf(src)
  const key = `${ws0[2].text}#1`
  const ws = wordsOf(src, { [key]: [] })
  assert.ok(ws[0].breaks.length > 0, '第一次出现仍有词表断点')
  assert.equal(ws[2].breaks.length, 0, '第二次出现被自定义为空')
})

check('自定义断点来源标为 custom', () => {
  const w = wordsOf('measure', { 'measure#0': [3] })[0]
  assert.deepEqual(
    w.breaks.map((b) => b.origin),
    ['custom'],
  )
  assert.equal(w.breaks[0].index, 3)
})

check('临界宽度二分：达到临界宽度后溢出消失', () => {
  const ts = tokenize('§12345678901234567890')
  assert.ok(layout(ts, 40, 16, measure).overflowCount > 0)
  const crit = criticalWidth(ts, 16, measure, 400)
  assert.equal(crit.overflow, false)
  assert.equal(layout(ts, crit.width, 16, measure).overflowCount, 0)
})

check('firstPushed 找出窄栏第一个下行的词', () => {
  const ts = tokenize('one two three four five six seven')
  const wide = layout(ts, 160, 16, measure)
  const narrow = layout(ts, 80, 16, measure)
  const diff = firstPushed(wide, narrow)
  assert.ok(diff)
  assert.ok(diff.narrowLine > diff.wideLine)
})

check('源文偏移在折行后仍连续可追溯', () => {
  const src = 'hyphenation'
  const r = layout(tokenize(src), 40, 16, measure)
  const frags = r.lines.flatMap((l) => l.fragments)
  let cursor = 0
  for (const f of frags) {
    assert.equal(f.srcStart, cursor)
    cursor = f.srcEnd
  }
  assert.equal(cursor, src.length)
})

check('回归：词不在行首时硬连字符断点仍按绝对偏移生效', () => {
  // 自洽模拟：普通字符 8px、空格 4px、连字符 6px
  const m: MeasureFn = (text) => {
    let w = 0
    for (const ch of text) w += ch === ' ' ? 4 : ch === '-' ? 6 : 8
    return w
  }
  // 'A well-' = 8+4+(4*8+6)=50；整词 'A well-known'=86 > 70
  const r = layout(tokenize('A well-known editor-in-chief opened.'), 70, 16, m)
  const first = r.lines[0].fragments.map((f) => f.text).join('')
  assert.equal(first, 'A well-', `行首应为 'A well-'，实际 '${first}'`)
  assert.equal(r.lines[0].fragments.at(-1)?.hyphen, 'hard')
  // 断点 index 是 token 相对坐标 5，但源文偏移应为 7（token.start=2）
  assert.equal(r.lines[0].fragments.at(-1)?.srcEnd, 7)
})

check('回归：软断词不在行首时同样按绝对偏移选断点', () => {
  const m: MeasureFn = (text) => {
    let w = 0
    for (const ch of text) w += ch === ' ' ? 4 : ch === '-' ? 6 : 8
    return w
  }
  // 'xx hy-' = 16+4+(16+6)=42 放得下；'xx hyphen-' 放不下
  const r = layout(tokenize('xx hyphenation'), 46, 16, m)
  const first = r.lines[0].fragments.map((f) => f.text).join('')
  assert.equal(first, 'xx hy-', `行首应为 'xx hy-'，实际 '${first}'`)
  assert.equal(r.lines[0].fragments.at(-1)?.hyphen, 'soft')
})

console.log(`\n全部 ${passed} 项通过`)
