import { buildSeats, eyeOf } from '../src/store'
import { firstBlocker } from '../src/geometry'
import { presets } from '../src/presets'

for (const p of presets) {
  const seats = buildSeats(p.seatConfig)
  console.log(`\n=== ${p.name} ===`)
  for (const t of p.targets) {
    const lines = []
    for (const seat of seats) {
      const r = firstBlocker(eyeOf(seat), { x: t.x, y: t.y, z: t.z }, p.sceneries)
      lines.push(`${seat.label}:${r.blocked ? '✗' + r.blockerName : '✓'}`)
    }
    console.log(` ${t.name}`)
    // 按排分组打印
    const rows = p.seatConfig.rows
    for (let r = 0; r < rows; r++) {
      console.log('  ' + lines.slice(r * p.seatConfig.perRow, (r + 1) * p.seatConfig.perRow).join(' '))
    }
  }
}
