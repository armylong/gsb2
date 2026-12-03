import { SCENARIOS, DEFAULT_RULES } from '../src/data'
import { deriveEvents, deriveVerdict, findConflicts, relationOf } from '../src/engine'
import type { Observation } from '../src/types'

for (const sc of SCENARIOS) {
  console.log(`\n=== ${sc.name} ===`)
  for (const lane of sc.lanes) {
    console.log(`\n[跑道${lane.laneNo}] ${lane.title}`)
    for (const att of lane.attempts) {
      const { events, rejectedObs } = deriveEvents(lane, att.id, [], DEFAULT_RULES)
      const verdict = deriveVerdict(lane, att.id, events, DEFAULT_RULES)
      for (const e of events) {
        const span = e.earliest === e.latest ? `帧${e.earliest + 1}` : `帧${e.earliest + 1}~${e.latest + 1}`
        console.log(`  事件 ${e.kind}: ${span} 关系=[${e.relations.map((r) => `帧${r.frameIndex + 1}:${r.relation}`).join(', ')}]`)
      }
      console.log(`  判定: ${verdict.status} — ${verdict.label}`)
      if (rejectedObs.length) console.log(`  被拒观察: ${rejectedObs.join(',')}`)
    }
    const conflicts = findConflicts(lane)
    console.log(`  冲突帧: ${conflicts.map((c) => c.frameIndex + 1).join(', ') || '无'}`)
  }
}

// 验证人工观察钉定后 A1 结论收窄
const a1 = SCENARIOS[0]!.lanes[0]!
const att = a1.attempts[0]!

const pinLine: Observation = {
  id: 'o1', side: 'inner', frameIndex: 7, event: 'fullRelease', mode: 'pin',
  text: '补看：第8帧（压线帧）时交棒人手指已张开', createdAt: 0,
}
const v1 = deriveVerdict(a1, att.id, deriveEvents(a1, att.id, [pinLine], DEFAULT_RULES).events, DEFAULT_RULES)
console.log('\n[补证] A1 钉定第8帧松开（压线帧，严格口径） →', v1.status, '|', v1.label)

const pinOut: Observation = {
  id: 'o2', side: 'outer', frameIndex: 7, event: 'fullRelease', mode: 'bracket', bracketEnd: 8,
  text: '外侧主张：松手不早于第8帧（压线～出区之间）', createdAt: 0,
}
const v2 = deriveVerdict(a1, att.id, deriveEvents(a1, att.id, [pinOut], DEFAULT_RULES).events, DEFAULT_RULES)
console.log('[补证] A1 bracket 收窄到第8-9帧之间 →', v2.status, '|', v2.label)

const pinBad: Observation = {
  id: 'o3', side: 'outer', frameIndex: 1, event: 'fullRelease', mode: 'pin',
  text: '误报', createdAt: 0,
}
console.log('[矛盾观察] 被拒 id =', deriveEvents(a1, att.id, [pinBad], DEFAULT_RULES).rejectedObs)

// 改一个事实（A1 出口线外移到 27m）后只影响该跑道
const edited = { ...a1, zone: { ...a1.zone, end: 27 } }
const v4 = deriveVerdict(edited, att.id, deriveEvents(edited, att.id, [], DEFAULT_RULES).events, DEFAULT_RULES)
console.log('[事实编辑] A1 出口线改到27m →', v4.status, '|', v4.label)
const a2 = SCENARIOS[0]!.lanes[1]!
const v5 = deriveVerdict(a2, a2.attempts[0]!.id, deriveEvents(a2, a2.attempts[0]!.id, [], DEFAULT_RULES).events, DEFAULT_RULES)
console.log('[隔离性] A2 仍为 →', v5.status, '|', v5.label)

// 宽松压线口径
const loose = { ...DEFAULT_RULES, strictLine: false }
const v6 = deriveVerdict(a1, att.id, deriveEvents(a1, att.id, [], loose).events, loose)
console.log('[规则切换] A1 宽松压线口径 →', v6.status, '|', v6.label)

// 首次接触即算完成的口径
const touchRule = { ...DEFAULT_RULES, requireFullRelease: false }
const v7 = deriveVerdict(a1, att.id, deriveEvents(a1, att.id, [], touchRule).events, touchRule)
console.log('[规则切换] A1 首次接触即算交上 →', v7.status, '|', v7.label)

console.log('\n[关系抽查] A1 帧8(棒24.9-25.4, 出口25) 严格:', relationOf(a1.frames[7]!, 10, 25, true))
console.log('[关系抽查] A1 帧9(棒26.0-26.5) 严格:', relationOf(a1.frames[8]!, 10, 25, true))
console.log('[关系抽查] A1 帧8 宽松（跨线按区内）:', relationOf(a1.frames[7]!, 10, 25, false))
