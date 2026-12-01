/* 开发期几何/场景校验：npm run verify
 * 打印每条边长度、每个配对在各号型下的判定与缺口站位，用于调坐标。 */
import { PAIRINGS, PIECES, NOTCHES } from '../src/pattern/catalog'
import { buildScenarioDataset } from '../src/pattern/scenarios'
import { evaluatePair, edgeGeom, notchGeometry } from '../src/pattern/check'
import type { ScenarioId, Thresholds } from '../src/pattern/types'

const th: Thresholds = { lengthTol: 0.3, notchTol: 0.8, gatherMin: 0.6, gatherMax: 2.2 }

for (const scenario of ['sew', 'gather', 'notch'] as ScenarioId[]) {
  const ds = buildScenarioDataset(scenario)
  console.log(`\n================ 场景: ${scenario} ================`)
  for (const sizeId of ['base', 'L', 'XL'] as const) {
    const size = ds[sizeId]
    console.log(`\n-- 号型 ${sizeId} (${size.code}) --`)
    for (const piece of PIECES) {
      for (const e of piece.edges) {
        const g = edgeGeom(e.id, size.points)
        console.log(`  ${e.id.padEnd(16)} ${e.label.padEnd(14)} L=${g.length.toFixed(2)} cm`)
      }
    }
    for (const p of PAIRINGS) {
      const r = evaluatePair(p.id, size.points, size.notchF, th)
      console.log(
        `  [${p.id}] A=${r.lenA.toFixed(2)} B=${r.lenB.toFixed(2)} d=${r.diffAB.toFixed(2)}` +
          (r.reserveExtra != null ? ` reserve=${r.reserveExtra.toFixed(2)}` : '') +
          ` => ${r.lengthVerdict} / notchMismatch=${r.notchMismatchCount} first=${r.firstMismatchKey ?? '-'}`,
      )
      for (const s of r.stations) {
        console.log(
          `      - ${s.key.padEnd(12)} dA=${s.dA?.toFixed(2) ?? '----'} dB=${s.dB?.toFixed(2) ?? '----'} ` +
            `Δ=${s.delta?.toFixed(2) ?? '----'} ${s.status}`,
        )
      }
    }
  }
  // 打印缺口实际坐标，便于画布定位核对
  const base = ds.base
  console.log('  缺口坐标(base):')
  for (const n of NOTCHES) {
    const g = notchGeometry(n.id, base.points, base.notchF)
    console.log(`    ${n.id.padEnd(9)} (${g.p.x.toFixed(1)}, ${g.p.y.toFixed(1)}) ownDist=${g.distanceOwn.toFixed(2)}`)
  }
}
