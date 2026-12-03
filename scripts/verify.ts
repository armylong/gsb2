// 无头校验: 把每段重放脚本按固定布局喂给 GestureEngine, 核对终态是否与 expect 一致。
// 运行: npm run verify
import { GestureEngine, type RegionId, type Vec } from '../src/gesture/engine'
import { SCRIPTS, checkExpect, type Metrics } from '../src/gesture/scripts'

const M: Metrics = { zoomW: 260, zoomH: 260, stripStep: 272, pageVpH: 640 }

// 模拟布局: 各区域的矩形(只需用于 比例→client 换算; 增量与矩形位置无关)
const RECTS: Record<RegionId, { x: number; y: number; w: number; h: number }> = {
  zoom: { x: 0, y: 0, w: M.zoomW, h: M.zoomH },
  strip: { x: 0, y: 0, w: 390, h: 300 },
  page: { x: 0, y: 0, w: 390, h: M.pageVpH },
}
const ZOOM = RECTS.zoom

let fail = 0
for (const s of SCRIPTS) {
  const engine = new GestureEngine()
  engine.zoom.setViewport(M.zoomW, M.zoomH)
  engine.page.max = 2 * M.pageVpH // 内容足够高

  const localOf = (region: RegionId, c: Vec): Vec | null =>
    region === 'zoom' ? { x: c.x - ZOOM.x, y: c.y - ZOOM.y } : null

  for (const ev of s.events) {
    const r = RECTS[ev.region]
    const client = { x: r.x + ev.fx * r.w, y: r.y + ev.fy * r.h }
    if (ev.type === 'down') engine.pointerDown(ev.region, ev.id, client, localOf(ev.region, client))
    else if (ev.type === 'move') {
      const region = engine.regionOf(ev.id) ?? ev.region
      engine.pointerMove(ev.id, client, localOf(region, client))
    } else if (ev.type === 'up') engine.pointerUp(ev.id)
    else engine.pointerCancel(ev.id)
  }

  const rows = checkExpect(engine, s, M)
  const bad = rows.filter((r) => !r.pass)
  const tag = bad.length === 0 ? 'PASS' : 'FAIL'
  if (bad.length > 0) fail++
  console.log(`\n[${tag}] ${s.id} — ${s.name}`)
  for (const r of rows) {
    console.log(`  ${r.pass ? '✓' : '✗'} ${r.field}: want ${r.want}, got ${r.got}`)
  }
}
console.log(fail === 0 ? '\n全部脚本终态一致 ✓' : `\n${fail} 个脚本不一致 ✗`)
process.exit(fail === 0 ? 0 : 1)
