import { SCENE_PRESETS } from '../src/core/scenes'
import { diagnoseAll, planCorrection, groupSummary } from '../src/core/geometry'

for (const s of SCENE_PRESETS) {
  console.log('\n========================================')
  console.log(`场景 ${s.id}  H=${s.horizonY} VP-A=${s.vpX.A} VP-B=${s.vpX.B}`)
  console.log(`points=${s.points.length} edges=${s.edges.length}`)
  const checks = diagnoseAll(s)
  for (const c of checks) {
    const m =
      c.angleError === null ? '' :
      ` ang=${c.angleError.toFixed(2)}° vpD=${c.vpDistance?.toFixed(1)} hΔ=${c.horizonDelta?.toFixed(0)} len=${c.length.toFixed(0)} vAng=${c.verticalAngle.toFixed(1)}`
    console.log(
      `  [${c.status.padEnd(10)}] ${c.edge.id.padEnd(12)} g=${(c.edge.group ?? '-').padEnd(1)} elig=${String(c.eligible).padEnd(5)}${m}  ${c.edge.label ?? ''}`,
    )
  }
  console.log('  summary A:', JSON.stringify(groupSummary(s, 'A')))
  console.log('  summary B:', JSON.stringify(groupSummary(s, 'B')))

  for (const g of ['A', 'B'] as const) {
    const ids = s.edges.filter((e) => e.group === g).map((e) => e.id)
    for (const pin of ['none', 'start', 'end'] as const) {
      for (const preserve of [false, true]) {
        const plan = planCorrection(s, { group: g, edgeIds: ids, pin, preserveShared: preserve })
        console.log(
          `  PLAN g=${g} pin=${pin.padEnd(5)} shared=${preserve ? 1 : 0}: moves=${plan.moves.length} conflicts=${plan.conflicts.length} blocked=[${[...plan.conflictEdgeIds].join(',')}] collateral=[${plan.collateral.map((c) => c.edgeIds.join('+')).join(' | ')}]`,
        )
        for (const cf of plan.conflicts) console.log(`      CONFLICT ${cf.kind}: ${cf.message}`)
      }
    }
  }
}
