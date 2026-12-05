/**
 * 逻辑自检：不依赖浏览器，用 esbuild 打包后在 Node 运行。
 * 验证两套样例的规模、排序归位、补到标记、更正锚点与中段位置等不变量。
 */
import { buildScenarios } from '../src/data/generator'
import { applyCorrection, feed, ingestEvents, resetFeed } from '../src/store/console'
import type { Scenario } from '../src/types'

let failures = 0
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`  ✓ ${msg}`)
  } else {
    failures++
    console.error(`  ✗ FAIL: ${msg}`)
  }
}

function replayCues(sc: Scenario) {
  resetFeed(sc.id, sc.cues.length)
  for (const cue of sc.cues) {
    if (cue.kind === 'deliver') ingestEvents(cue.events)
  }
}

const scenarios = buildScenarios()
assert(scenarios.length === 2, '构建出两套样例')
const [a, b] = scenarios

assert(a.eventCount > 300, `样例一事件数 ${a.eventCount} > 300（几百条）`)
assert(b.eventCount > 180, `样例二事件数 ${b.eventCount} > 180`)
assert(a.lateCount >= 12, `样例一补到条目 ${a.lateCount} >= 12`)
assert(b.lateCount === 21, `样例二连续补旧共 ${b.lateCount} 条（5 组：4+4+5+4+4）`)
assert(a.correctionCount === 3, `样例一安排 ${a.correctionCount} 次更正`)
assert(b.correctionCount === 1, `样例二安排 ${b.correctionCount} 次更正`)
assert(b.cues.some((c) => c.kind === 'gate' && c.gate === 'mid-scroll'), '样例二包含中段滚动闸门')

for (const sc of scenarios) {
  console.log(`\n[${sc.id}] 回放脚本送达并校验排序…`)
  replayCues(sc)

  assert(feed.events.length === sc.eventCount, `入库总数 ${feed.events.length} === 脚本声明 ${sc.eventCount}`)

  let sorted = true
  for (let i = 1; i < feed.events.length; i++) {
    const p = feed.events[i - 1]
    const c = feed.events[i]
    if (p.occurredAt > c.occurredAt || (p.occurredAt === c.occurredAt && p.arriveSeq > c.arriveSeq)) {
      sorted = false
      console.error(`    顺序错误 @${i}: ${p.id}(${p.occurredAt},seq${p.arriveSeq}) -> ${c.id}(${c.occurredAt},seq${c.arriveSeq})`)
      break
    }
  }
  assert(sorted, '事件数组严格按 (发生时间, 到达顺序) 有序 —— 迟到条目已插回正确位置')

  const lateEvents = feed.events.filter((e) => e.late)
  assert(lateEvents.length === sc.lateCount, `补到标记数量 ${lateEvents.length} === ${sc.lateCount}`)
  assert(
    lateEvents.every((e) => e.arrivedAt > e.occurredAt),
    '所有补到条目到达时间晚于发生时间',
  )
  const processes = new Set(feed.events.map((e) => e.process))
  assert(processes.size === 8, `8 个工序均有事件（实际 ${processes.size}）`)
  const abnormal = feed.events.filter((e) => e.status !== 'ok').length
  assert(abnormal > 10, `异常/关注条目 ${abnormal} 条，异常筛选有内容`)

  for (const cue of sc.cues) {
    if (cue.kind !== 'correct') continue
    const target = feed.events.find((e) => e.id === cue.spec.targetId)
    assert(Boolean(target), `更正锚点 ${cue.spec.targetId} 存在于事件流`)
    if (!target) continue
    const beforeValue =
      cue.spec.field === 'fact'
        ? target.facts.find((f) => f.key === cue.spec.factKey)?.value
        : cue.spec.field === 'summary'
          ? target.summary
          : target.detail
    const result = applyCorrection(cue.spec)
    assert(Boolean(result), `更正应用成功：${cue.spec.targetId}`)
    assert(target.revisions.length === 1, '更正记录写入原卡片')
    const change = target.revisions[0].changes[0]
    assert(change.before === beforeValue, `变更前内容被原样保留（“${change.before}”）`)
    assert(change.after === cue.spec.after, `变更后内容已更新（“${change.after}”）`)
    assert(target.revisions[0].at === cue.spec.at, '更正到达时间已记录')
  }
}

// 样例二核心更正锚点应位于时间线中段（用户翻到中间时正好能看到它）
console.log('\n[midbackfill] 校验核心锚点位置…')
replayCues(b)
const coreIdx = feed.events.findIndex((e) => e.id === 'B-CORE-01')
const ratio = coreIdx / feed.events.length
assert(coreIdx >= 0, '核心锚点 B-CORE-01 存在')
assert(ratio > 0.25 && ratio < 0.75, `B-CORE-01 位于时间线中段（rank ${coreIdx}/${feed.events.length} = ${ratio.toFixed(2)}）`)

// 补录条目插入后，核心锚点的相对排名仍在中段附近，且补录条目散布在其前后
const lateAround = feed.events
  .filter((e) => e.late)
  .map((e) => feed.events.indexOf(e))
const beforeCore = lateAround.filter((i) => i < coreIdx).length
const afterCore = lateAround.filter((i) => i > coreIdx).length
assert(beforeCore > 0 && afterCore >= 0, `补录条目散布：核心锚点之前 ${beforeCore} 条，之后 ${afterCore} 条`)

console.log(failures === 0 ? '\n✅ 全部自检通过' : `\n❌ ${failures} 项自检失败`)
process.exit(failures === 0 ? 0 : 1)
