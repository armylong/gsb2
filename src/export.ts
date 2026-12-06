import { eyeOf, state, visibility } from './store'
import { fmt } from './geometry'
import type { Seat, Target } from './types'

export const RULE_TEXT =
  '判断口径: 每块布景视为三维盒子(平面 footprint × 高度 h)。视线为眼睛到目标的线段, 与盒子相交即判被挡——平面恰好擦过边、侧面恰好擦过顶都算挡(闭区间, 保守)。「最先挡住」= 沿视线方向参数 t 最小的布景, 遮挡点取视线进入其 footprint 处。'

function cellFor(seat: Seat, target: Target): string {
  const r = visibility(seat, target)
  if (!r.blocked) return '✓ 可见'
  const p = r.point!
  return `✗ ${r.blockerName} @(${fmt(p.x, 1)},${fmt(p.y, 1)})`
}

/** 生成能读懂判断口径的座位检查表 (Markdown) */
export function buildChecklist(): string {
  const seats = state.compareSeatIds.length
    ? state.seats.filter((s) => state.compareSeatIds.includes(s.id))
    : state.seats
  const lines: string[] = []
  lines.push('# 座位视线检查表')
  lines.push('')
  lines.push(RULE_TEXT)
  lines.push('')
  lines.push('## 布景')
  for (const s of state.sceneries) {
    lines.push(`- ${s.name}: 平面 x[${fmt(s.x, 1)}, ${fmt(s.x + s.w, 1)}] y[${fmt(s.y, 1)}, ${fmt(s.y + s.d, 1)}], 高 ${fmt(s.h)}m`)
  }
  lines.push('')
  lines.push('## 目标')
  for (const t of state.targets) {
    lines.push(`- ${t.name}: (${fmt(t.x, 1)}, ${fmt(t.y, 1)}), 高 ${fmt(t.z)}m`)
  }
  lines.push('')
  if (state.baseline) lines.push('> 注: 当前已冻结过一版布景, 本表按「当前」布景位置计算。')
  lines.push(`> 范围: ${state.compareSeatIds.length ? '所选对比座位组' : '全部座位'} (${seats.length} 个)`)
  lines.push('')
  const header = ['座位', '眼高(m)', ...state.targets.map((t) => t.name)]
  lines.push(`| ${header.join(' | ')} |`)
  lines.push(`| ${header.map(() => '---').join(' | ')} |`)
  for (const seat of seats) {
    const eye = eyeOf(seat)
    lines.push(`| ${seat.label} | ${fmt(eye.z)} | ${state.targets.map((t) => cellFor(seat, t)).join(' | ')} |`)
  }
  lines.push('')
  return lines.join('\n')
}

export function downloadChecklist(): void {
  const blob = new Blob([buildChecklist()], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = '座位视线检查表.md'
  a.click()
  URL.revokeObjectURL(url)
}
