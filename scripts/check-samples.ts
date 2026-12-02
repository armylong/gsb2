/* 开发期校验：打印两套样例在 plan/sim 下的全部空档，并验证调期候选的 diff。
   运行：npx esbuild scripts/check-samples.ts --bundle --platform=node --format=esm --outfile=tmp/check.mjs && node tmp/check.mjs */
import { SAMPLES } from '../src/samples'
import {
  computeGaps,
  effectiveGroups,
  candidatesForGap,
  evaluatePreview,
} from '../src/analysis'
import { ordFromISO, fmtMD } from '../src/date'

let failures = 0
function assert(cond: boolean, msg: string): void {
  if (!cond) {
    failures += 1
    console.error(`  ✗ ASSERT FAIL: ${msg}`)
  } else {
    console.log(`  ✓ ${msg}`)
  }
}

for (const s of SAMPLES) {
  const draft = { groups: s.groups, reserved: [...s.reserved], offsets: { ...s.offsets } }
  console.log(`\n================ ${s.name} (${s.season.start} ~ ${s.season.end}, ${s.cellCount}格) ================`)

  for (const source of ['plan', 'sim'] as const) {
    const eff = effectiveGroups(draft, source)
    const gaps = computeGaps(s.season, s.cellCount, draft.reserved, eff)
    console.log(`\n--- [${source}] 共 ${gaps.length} 段空档 ---`)
    for (const g of gaps) {
      console.log(
        `  格${String(g.cell + 1).padStart(2, ' ')} ${g.kind.padEnd(9)} ${fmtMD(g.startOrd)}–${fmtMD(
          g.endOrd,
        )} ${String(g.days).padStart(3)}天  L=${g.leftId ?? '-'} R=${g.rightId ?? '-'}`,
      )
    }
  }

  const planEff = effectiveGroups(draft, 'plan')
  const planGaps = computeGaps(s.season, s.cellCount, draft.reserved, planEff)

  // 固定留白格的所有空档必须归类 reserved
  for (const cell of s.reserved) {
    const gs = planGaps.filter((g) => g.cell === cell)
    assert(gs.length > 0 && gs.every((g) => g.kind === 'reserved'), `样例 ${s.id} 留白格 ${cell + 1} 全部归类 reserved`)
  }

  // 每个花组的日期/天数自洽：结束日 = 开始 + duration
  for (const g of s.groups) {
    const e = planEff.find((x) => x.group.id === g.id)!
    assert(e.endOrd - e.startOrd === g.duration, `${g.name} 天数自洽 (${g.duration})`)
  }

  // 调期候选评估：对每段 bridge 空档，两个精确候选都应能让该空档不再与预览空档重叠
  const bridges = planGaps.filter((g) => g.kind === 'bridge')
  let tested = 0
  for (const g of bridges.slice(0, 6)) {
    const cands = candidatesForGap(g, planEff)
    for (const c of cands) {
      const ev = evaluatePreview(draft, s.season, s.cellCount, 'plan', {
        source: 'plan',
        groupId: c.groupId,
        delta: c.delta,
      })
      const stillOverlap = ev.next.some(
        (ng) => ng.cell === g.cell && ng.startOrd <= g.endOrd && ng.endOrd >= g.startOrd,
      )
      if (!stillOverlap) tested += 1
      assert(!stillOverlap, `${s.id} 格${g.cell + 1} ${fmtMD(g.startOrd)} 空档被「${c.groupName}」${c.moveLabel} 接上`)
    }
  }
  console.log(`  调期候选验证通过数: ${tested}`)
}

// 重点边界：样例一 4/30 必须是 1 天空档（牡丹→芍药交接一天）
const a = SAMPLES[0]
const aGaps = computeGaps(a.season, a.cellCount, a.reserved, effectiveGroups({ groups: a.groups, reserved: a.reserved, offsets: a.offsets }, 'plan'))
const handoff = aGaps.find((g) => g.cell === 0 && g.startOrd === ordFromISO('2027-04-30') && g.days === 1)
assert(!!handoff, '样例一 第1格 4月30日 为仅 1 天的交接空档')

// 重点边界：样例二 7/9 与 9/19 各为 1 天空档
const b = SAMPLES[1]
const bGaps = computeGaps(b.season, b.cellCount, b.reserved, effectiveGroups({ groups: b.groups, reserved: b.reserved, offsets: b.offsets }, 'plan'))
for (const iso of ['2027-07-09', '2027-09-19']) {
  const o = ordFromISO(iso)
  const h = bGaps.find((g) => g.startOrd === o && g.days === 1)
  assert(!!h, `样例二 右区 ${iso} 为 1 天交接空档`)
}

// 模拟源下固定组偏移必须为 0
const bSim = effectiveGroups({ groups: b.groups, reserved: b.reserved, offsets: b.offsets }, 'sim')
for (const g of b.groups.filter((x) => x.fixed)) {
  const e = bSim.find((x) => x.group.id === g.id)!
  assert(e.startOrd === ordFromISO(g.start), `固定组「${g.name}」在迟开模拟中不移动`)
}
const nonFixed = bSim.find((e) => e.group.id === 'b-salvia')!
assert(nonFixed.startOrd - ordFromISO('2027-08-20') === (b.offsets['一串红'] ?? 0), '非固定品种按 offsets 偏移')

// 按天 diff 的关键场景：郁金香提前 9 天补齐格1季初空档，
// 但它的谢花日也提前 9 天，把格1 原 4/5–4/11 的桥接空档撑大，新露出 3/27–4/4 共 9 天
{
  const draftA = { groups: a.groups, reserved: [...a.reserved], offsets: { ...a.offsets } }
  const ev = evaluatePreview(draftA, a.season, a.cellCount, 'plan', {
    source: 'plan',
    groupId: 'a-tulip',
    delta: -9,
  })
  const run = ev.diff.openedRuns.find((r) => r.cell === 0)
  assert(
    !!run &&
      run.startOrd === ordFromISO('2027-03-27') &&
      run.endOrd === ordFromISO('2027-04-04') &&
      run.days === 9,
    '郁金香提前9天：按天 diff 精确报出格1 3/27–4/4 新露出 9 天',
  )
}

// 干净方案：样例二右区 7/9 一天交接，向日葵提前 1 天，不产生任何新露出
{
  const draftB = { groups: b.groups, reserved: [...b.reserved], offsets: { ...b.offsets } }
  const ev = evaluatePreview(draftB, b.season, b.cellCount, 'plan', {
    source: 'plan',
    groupId: 'b-sunflower',
    delta: -1,
  })
  assert(ev.diff.openedRuns.length === 0, '向日葵提前1天接 7/9 空档：无新露出空白')
  const closed79 = ev.diff.closed.filter((g) => g.startOrd === ordFromISO('2027-07-09')).length
  assert(closed79 === 2, '向日葵提前1天同时关闭第9、10格的 7/9 一天空档')
}

console.log(`\n${failures === 0 ? '🎉 全部校验通过' : `❌ ${failures} 项失败`}`)
process.exit(failures === 0 ? 0 : 1)
