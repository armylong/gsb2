/**
 * 接线表导出：按分区排序的 CSV（带 UTF-8 BOM，Excel 直接打开不乱码），
 * 以及浏览器端下载工具。纯前端生成，不经过任何服务。
 */
import type { FixtureSpec, PatchVersion, Zone } from '../types'
import { rangeText, specWidth } from './placement'

export interface WiringRow {
  zoneOrder: number
  zoneName: string
  zoneRange: string
  groupId: string
  groupName: string
  specName: string
  width: number
  start: number
  end: number
  numbers: string
  range: string
  locked: '是' | '否'
  note: string
}

/** 按分区顺序 → 起始号码 → id 排序，生成接线表行 */
export function buildWiringRows(
  version: PatchVersion,
  zones: readonly Zone[],
  specs: readonly FixtureSpec[],
): WiringRow[] {
  const zoneById = new Map(zones.map((z) => [z.id, z]))
  return [...version.groups]
    .map((g): WiringRow => {
      const zone = zoneById.get(g.zoneId)
      const width = specWidth(specs, g.specId)
      const end = g.start + width - 1
      const numbers = Array.from({ length: width }, (_, i) => String(g.start + i)).join(' ')
      return {
        zoneOrder: zone?.order ?? 999,
        zoneName: zone?.name ?? g.zoneId,
        zoneRange: zone ? `${zone.min}–${zone.max}` : '',
        groupId: g.id,
        groupName: g.name,
        specName: specs.find((s) => s.id === g.specId)?.name ?? g.specId,
        width,
        start: g.start,
        end,
        numbers,
        range: rangeText(g.start, width),
        locked: g.locked ? '是' : '否',
        note: g.note ?? '',
      }
    })
    .sort((a, b) => a.zoneOrder - b.zoneOrder || a.start - b.start || a.groupId.localeCompare(b.groupId))
}

const CSV_HEADERS = [
  '分区顺序',
  '分区',
  '分区号码范围',
  '灯组编号',
  '灯组名称',
  '灯具规格',
  '占号宽度',
  '起始号码',
  '结束号码',
  '占用号码',
  '号码区间',
  '锁定',
  '备注',
]

function csvEscape(value: string | number): string {
  const s = String(value)
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

export function buildWiringCsv(rows: readonly WiringRow[], versionLabel: string): string {
  const lines = [
    `# 舞台灯具虚拟接线表（${versionLabel}）`,
    `# 导出时间,${new Date().toLocaleString('zh-CN')}`,
    CSV_HEADERS.map(csvEscape).join(','),
  ]
  for (const r of rows) {
    lines.push(
      [
        r.zoneOrder,
        r.zoneName,
        r.zoneRange,
        r.groupId,
        r.groupName,
        r.specName,
        r.width,
        r.start,
        r.end,
        r.numbers,
        r.range,
        r.locked,
        r.note,
      ]
        .map(csvEscape)
        .join(','),
    )
  }
  return '﻿' + lines.join('\r\n')
}

export function downloadText(filename: string, content: string, mime = 'text/csv;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function timestampSlug(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`
}
