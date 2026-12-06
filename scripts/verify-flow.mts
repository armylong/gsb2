import { applyPreset, computeChanges, freezeBaseline, state, updateSceneryGeometry, visibility } from '../src/store'
import { presets } from '../src/presets'

// 预设 A
applyPreset(presets[0])
console.log('座位数:', state.seats.length, '目标数:', state.targets.length)

// 初次全部计算
let blocked = 0
for (const s of state.seats) for (const t of state.targets) if (visibility(s, t).blocked) blocked++
console.log('初始被挡判断数:', blocked)

// 冻结, 然后移动前板 → 只重算受影响的
freezeBaseline()
const front = state.sceneries[0]
const old = { x: front.x, y: front.y, w: front.w, d: front.d }
front.x += 3 // 往右挪 3m, 让出左侧
updateSceneryGeometry(front, old)
console.log('增量统计:', state.lastUpdate)

const changes = computeChanges()
console.log('变化数:', changes.length)
for (const c of changes.slice(0, 6)) {
  console.log(` ${c.kind === 'gained' ? '得益' : '变差'} ${c.seatLabel} ${c.targetName} 原:${c.before.blockerName ?? '可见'} 现:${c.now.blockerName ?? '可见'}`)
}
if (changes.length === 0) throw new Error('预期移动前板后应有变化')
if (!changes.some((c) => c.kind === 'gained')) throw new Error('预期有得益座位')
console.log('OK')
