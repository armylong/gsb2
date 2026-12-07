/* 领域逻辑自测入口：由 esbuild 打包后用 node 运行（见 package.json 的 selftest）。 */
import { generateSample, REF_ANCHOR } from '../src/lib/sample'
import { buildConversion, calibrationIssues } from '../src/lib/calibration'
import { autoMatchPairs, measureAll, manualPair, candidatesFor } from '../src/lib/pairing'
import { buildEventsCsv, buildPairsCsv, buildWorkbookJson } from '../src/lib/exporter'
import { parseTime, formatTime } from '../src/lib/time'
import type { AppState } from '../src/lib/types'

let failures = 0
let passes = 0
function assert(cond: boolean, msg: string): void {
  if (cond) {
    passes++
    console.log(`  ok  ${msg}`)
  } else {
    failures++
    console.error(`FAIL  ${msg}`)
  }
}

// ---- 时间工具 ----
assert(parseTime('09:05:30') === 9 * 3600 + 5 * 60 + 30, 'parseTime 解析 HH:MM:SS')
assert(parseTime('12:00:00.5') === 12 * 3600 + 0.5, 'parseTime 支持小数秒')
assert(parseTime('3661') === 3661, 'parseTime 支持纯秒')
assert(parseTime('25:00:00') === null, 'parseTime 拒绝越界分钟')
assert(formatTime(9 * 3600 + 12, 1) === '09:00:12.0', 'formatTime 输出带小数')

// ---- 样例生成 ----
const gen = generateSample()
assert(gen.groups.length === 2, '样例含前后两组对时')
assert(gen.events.length === 43, `样例共 43 条原始信号（实际 ${gen.events.length}）`)
assert(gen.events.filter((e) => e.clock === 'A').length === 22, '钟 A 22 条（21 物理 +1 重复）')
assert(gen.events.filter((e) => e.clock === 'B').length === 21, '钟 B 21 条（20 物理 +1 重复）')

const bundle = buildConversion(gen.groups, gen.events)
assert(calibrationIssues(gen.groups).length === 0, '初始校准无时序冲突')
assert(gen.events.every((e) => bundle.byEvent.get(e.id)?.ref !== null), '所有事件都能换算到参考时间')
const extrap = gen.events.filter((e) => bundle.byEvent.get(e.id)?.kind === 'extrap')
assert(extrap.length === 4, `校准范围外读数 4 条（实际 ${extrap.length}）`)
assert(gen.events.some((e) => e.sampleTag === 'early-out'), '含校准点之前的读数')
assert(gen.events.some((e) => e.sampleTag === 'late-out'), '含校准点之后的读数')
assert(gen.events.filter((e) => e.sampleTag === 'duplicate').length === 2, '两边各注入 1 条重复报')

// 虚拟钟速率确实不同且方向正确
const modelA = bundle.models.A
const modelB = bundle.models.B
assert(modelA.rate !== null && modelA.rate > 1.004, `钟 A 走快 rate=${modelA.rate?.toFixed(5)}`)
assert(modelB.rate !== null && modelB.rate < 0.997, `钟 B 走慢 rate=${modelB.rate?.toFixed(5)}`)

// ---- 自动配对 ----
const eventsById = new Map(gen.events.map((e) => [e.id, e]))
const evA = gen.events.filter((e) => e.clock === 'A')
const evB = gen.events.filter((e) => e.clock === 'B')
const pairs = autoMatchPairs(evA, evB, bundle.byEvent, 20)
assert(pairs.length === 19, `容差自动配对 19 对（实际 ${pairs.length}）`)
const gaps = measureAll(pairs, eventsById, bundle.byEvent, 20)
const maxGap = Math.max(...[...gaps.values()].map((g) => g.absGap ?? 999))
assert(maxGap < 3, `初始配对偏差均 <3s（最大 ${maxGap.toFixed(2)}s）`)
assert([...gaps.values()].every((g) => g.withinTol), '初始配对全部在 ±20s 容差内')

const pairedIds = new Set(pairs.flatMap((p) => [p.aId, p.bId]))
const dupExtras = gen.events.filter((e) => e.sampleTag === 'duplicate' && !pairedIds.has(e.id))
assert(dupExtras.length === 2, `两条重复报的多余信号未被配对（实际 ${dupExtras.length}）`)
const missOnly = gen.events.filter((e) => !pairedIds.has(e.id) && e.sampleTag !== 'duplicate')
assert(missOnly.length === 3, `漏报导致的 3 条单侧信号未配对（实际 ${missOnly.length}）`)

// ---- 候选与人工改配挤掉 ----
const unpairedDupA = gen.events.find((e) => e.sampleTag === 'duplicate' && e.clock === 'A' && !pairedIds.has(e.id))!
const cands = candidatesFor(unpairedDupA, evB, eventsById, bundle.byEvent, pairs, 20)
assert(cands.length >= 1, '为重复多余信号列出对侧候选')
assert(cands[0].absDelta <= cands[cands.length - 1].absDelta, '候选按距离升序')
const stolen = cands[0].event
const oldPair = pairs.find((p) => p.bId === stolen.id)
assert(!!oldPair, '最近候选当前已被一条自动配对占用（竞争场景成立）')
const { next, displaced } = manualPair(unpairedDupA.id, stolen.id, pairs)
assert(displaced.length === 1, '人工选择挤掉恰好 1 条旧配对')
assert(next.length === pairs.length, '一对一配对总数不变')
assert(next.some((p) => p.source === 'manual' && p.reviewed && p.aId === unpairedDupA.id && p.bId === stolen.id), '新配对为人工且已核对')
const freedId = displaced[0].aId
assert(freedId === oldPair!.aId, '被挤掉的是原配对的钟 A 信号')

// ---- 需求 4：调整一处校准后重绘 + 超容差 ----
const shiftedGroups = gen.groups.map((g) => ({ ...g }))
const gNoon = shiftedGroups.find((g) => g.refTime === 12 * 3600)!
gNoon.aReading = (gNoon.aReading ?? 0) + 30
const bundleShifted = buildConversion(shiftedGroups, gen.events)
const gapsShifted = measureAll(pairs, eventsById, bundleShifted.byEvent, 20)
const flagged = [...gapsShifted.values()].filter((g) => !g.withinTol)
assert(flagged.length >= 5, `钟A末次读数 +30s 后至少 5 对超容差（实际 ${flagged.length}）`)
// 校准点本身位置不变（12:00 读数仍映射到 12:00）
const noonConv = bundleShifted.models.A.byReading.find((p) => p.ref === 12 * 3600)
assert(!!noonConv && Math.abs(noonConv.reading - (gNoon.aReading as number)) < 1e-9, '被修改的校准点自身一致')

// ---- 需求 5：倒挂检测 + 上一版换算仍可计算 ----
const invertedGroups = gen.groups.map((g) => ({ ...g }))
const g09 = invertedGroups.find((g) => g.refTime === REF_ANCHOR)!
invertedGroups.push({
  id: 'cg-inv-test',
  refTime: REF_ANCHOR + 30 * 60,
  aReading: (g09.aReading ?? REF_ANCHOR) - 14 * 60,
  bReading: g09.bReading,
})
const invIssues = calibrationIssues(invertedGroups)
assert(invIssues.some((i) => i.kind === 'inversion' && i.clock === 'A'), '检测到钟 A 时序倒挂并定位两项')
assert(invIssues.every((i) => i.groupIds.length === 2), '每条冲突都标出涉及的两项校准')
const previousBundle = buildConversion(gen.groups, gen.events)
assert(previousBundle.models.A.usable && previousBundle.models.B.usable, '上一版（无冲突）换算模型仍可用')
const invBundle = buildConversion(invertedGroups, gen.events)
assert(gen.events.every((e) => invBundle.byEvent.get(e.id)?.ref !== null), '即使倒挂，当前换算仍给出位置（供对照）')

// ---- 导出：未成对信号也在清单里 ----
const stateLike = {
  events: gen.events,
  pairs,
  tolerance: 20,
  versions: [{ id: 'v1', seq: 1 }],
  activeVersionId: 'v1',
  groups: gen.groups,
  config: gen.config,
  domain: gen.domain,
  snapshots: [],
} as unknown as AppState
const csv = buildEventsCsv(stateLike, bundle, gaps)
assert(csv.startsWith('﻿'), '事件 CSV 带 BOM（Excel 中文）')
assert(csv.includes('未配对'), '事件 CSV 包含未配对状态行')
assert(csv.includes('范围外推'), '事件 CSV 包含外推分类')
assert(csv.split('\r\n').length === gen.events.length + 1, `CSV 行数 = 表头 + ${gen.events.length} 事件（实际数据行 ${csv.split('\r\n').length - 1}）`)

const confirmedPairs = pairs.map((p, i) => (i === 0 ? { ...p, reviewed: true } : p))
const gapsConfirmed = measureAll(confirmedPairs, eventsById, bundle.byEvent, 20)
const csvConfirmed = buildEventsCsv({ ...stateLike, pairs: confirmedPairs }, bundle, gapsConfirmed)
assert(csvConfirmed.includes('已核对'), '核对后的配对进入导出清单')
const pairsCsv = buildPairsCsv({ ...stateLike, pairs: confirmedPairs }, bundle, gapsConfirmed)
assert(pairsCsv.includes('人工选择') === false && pairsCsv.includes('容差辅助'), '配对 CSV 标注自动方式')
assert(pairsCsv.includes('已核对'), '配对 CSV 含核对状态')
const json = buildWorkbookJson(stateLike, bundle)
const parsed = JSON.parse(json)
assert(Array.isArray(parsed.events) && parsed.events.length === 43, 'JSON 全量含 43 事件')
assert(parsed.converted && Object.keys(parsed.converted).length === 43, 'JSON 含每条事件换算结果')

console.log(`\n${passes} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
