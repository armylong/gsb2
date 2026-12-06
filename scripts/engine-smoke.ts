// 引擎冒烟测试：node --experimental-strip-types 直接跑 TS
import { INITIAL_ASSETS, INITIAL_CARDS } from '../src/data/mock.ts'
import { buildTranscript, detectIssues, diffBaseline, affectedCards, summarizeDiff } from '../src/lib/engine.ts'

let failures = 0
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}`)
  else {
    failures++
    console.error(`  ✗ ${name} ${detail}`)
  }
}

const entries = buildTranscript(INITIAL_CARDS, INITIAL_ASSETS)
const issues = detectIssues(INITIAL_CARDS, INITIAL_ASSETS, entries)

console.log('— 初始练习数据 —')
for (const e of entries) {
  console.log(
    `  ${e.key.padEnd(5)} [${e.role}]`,
    e.skipped ? '跳过' : e.spoken === '' ? '⚠空名' : `“${e.spoken.slice(0, 22)}…”`,
    `来源=${e.source} 失败=${e.brokenImage}`,
  )
}

console.log('\n— 问题检测 —')
for (const i of issues) console.log(`  [${i.kind}] ${i.message}`)

const kinds = new Map(issues.map((i) => [i.kind, i]))
void kinds
check('检测到空名称（c7 按钮）', issues.some((i) => i.kind === 'emptyName' && i.cardIds.includes('c7')))
check('检测到同一句听两遍（c8）', kinds.has('doubleRead') && kinds.get('doubleRead')!.cardIds.includes('c8'))
check('检测到引用不存在（c9）', kinds.has('dangling') && kinds.get('dangling')!.cardIds.includes('c9'))

// c1 与 c5 都跟随 a-water 的共用说明 → 说明重复
const dup = issues.find((i) => i.kind === 'duplicate')
check('检测到说明重复（c1/c5 共用同一 alt）', !!dup && dup.cardIds.includes('c1') && dup.cardIds.includes('c5'))

// 装饰图 c4 跳过
check('装饰图 c4 被跳过', entries.some((e) => e.cardId === 'c4' && e.skipped && e.source === 'none'))

// c6 图注不可见 → 回落到图片说明
const c6 = entries.filter((e) => e.cardId === 'c6')
check('c6 图注隐藏后改读图片说明', c6.length === 1 && c6[0].source === 'sharedAlt')

// c9 悬空引用 → broken 且读到文件名兜底
const c9 = entries.find((e) => e.cardId === 'c9')!
check('c9 悬空引用按加载失败处理并给占位名', c9.brokenImage && c9.source === 'empty' && c9.spoken.includes('a-removed'))

console.log('\n— 影响面查询 —')
const followers = affectedCards('a-water', INITIAL_CARDS).map((c) => c.id)
check('a-water 共用说明的跟随者含 c1（c5 改用故障副本）', followers.includes('c1'),
  `实际: ${followers.join(',')}`)
check('写了例外说明的 c8 不算跟随者', !followers.includes('c8'))

console.log('\n— 基线比对（模拟移动 c1 到末尾）—')
const baseline = {
  savedAt: Date.now(),
  entries: entries.map((e) => ({ key: e.key, spoken: e.spoken, cardId: e.cardId, role: e.role, source: e.source })),
  cardTitles: Object.fromEntries(INITIAL_CARDS.map((c) => [c.id, c.title])),
}
const movedCards = [...INITIAL_CARDS.slice(1), INITIAL_CARDS[0]]
const afterMove = buildTranscript(movedCards, INITIAL_ASSETS)
const diffed = diffBaseline(baseline, afterMove)
const summary = summarizeDiff(diffed)
check('移动后无新增/消失', summary.added === 0 && summary.removed === 0, JSON.stringify(summary))
check('移动后出现挪位条目', summary.moved > 0, `moved=${summary.moved}`)

// 模拟删除一张卡片 → 消失
const removed = INITIAL_CARDS.filter((c) => c.id !== 'c4')
const diffDel = diffBaseline(baseline, buildTranscript(removed, INITIAL_ASSETS))
check('删除 c4 后对应条目标记为消失', diffDel.some((d) => d.cardId === 'c4' && d.status === 'removed'))

console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
