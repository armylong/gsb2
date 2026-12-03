import type { ExportDoc } from '../state/board'
import { KIND_LABEL, SLOT_LABEL } from '../engine/wardrobe'
import type { ItemDef } from '../engine/types'

const CONFIRM_LABEL = {
  ok: '已确认',
  stale: '确认已过期',
  none: '未确认',
} as const

/** 导出为可直接贴到戏服间白板/群里的纯文本。 */
export function exportDocToText(doc: ExportDoc): string {
  const lines: string[] = []
  lines.push(`《${doc.show}》换装准备单`)
  lines.push(`生成时间：${new Date(doc.generatedAt).toLocaleString()}`)
  lines.push('')

  doc.segments.forEach((seg, i) => {
    lines.push(`— ${i + 1}. ${seg.title} [${CONFIRM_LABEL[seg.confirmed]}]`)
    lines.push('  本段需备件：')
    for (const it of seg.prepareItems) {
      const from = it.substitutedFrom ? `（替代 ${it.substitutedFrom}）` : ''
      lines.push(
        `    · ${it.name}${from} | ${KIND_LABEL[it.kind as ItemDef['kind']] ?? it.kind} | ${
          SLOT_LABEL[it.slot as ItemDef['slot']] ?? it.slot
        } | 色 ${it.color}`,
      )
    }
    if (seg.incomingChange) {
      lines.push(`  上段衔接（${seg.incomingChange.label}）${seg.incomingChange.actions} 步：`)
      for (const p of seg.incomingChange.problems) lines.push(`    ! ${p}`)
      for (const s of seg.incomingChange.steps) {
        lines.push(`    ${s.action === 'add' ? '＋' : '－'} ${s.item}${s.temp ? '（临时）' : ''} — ${s.detail}`)
      }
    }
    lines.push(`  本段动作 ${seg.withinChange.actions} 步：`)
    for (const p of seg.withinChange.problems) lines.push(`    ! ${p}`)
    for (const s of seg.withinChange.steps) {
      lines.push(`    ${s.action === 'add' ? '＋' : '－'} ${s.item}${s.temp ? '（临时）' : ''} — ${s.detail}`)
    }
    if (!seg.withinChange.feasible) lines.push('    ※ 本段换装不可行，需要另行调整方案')
    lines.push('')
  })

  const stale = doc.segments.filter((s) => s.confirmed === 'stale')
  if (stale.length) {
    lines.push(`过期待复核：${stale.map((s) => s.title).join('、')}`)
  }
  return lines.join('\n')
}
