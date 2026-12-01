// 时间表导出：写清实际起止钟面、每段原始填写口径、锚点方式与冲突状态。
// 有 error 级冲突的计划不提供「正式时间表」导出，只能存本地草稿。

import type { CompiledPlan, Plan, WaitItem } from './types'
import { anchorText, basisText } from './engine/schedule'
import { formatClock, formatDuration } from './lib/clock'

const DISCLAIMER =
  '本表为陶艺课教学模拟产物：全部温度/时间均为人工假数字，未连接任何窑炉设备，不能用于真实烧制。'

export function buildMarkdown(plan: Plan, compiled: CompiledPlan): string {
  const now = new Date()
  const lines: string[] = []
  lines.push(`# ${plan.name} · 温程时间表（模拟）`)
  lines.push('')
  lines.push(`- 导出时间：${now.toLocaleString('zh-CN', { hour12: false })}`)
  lines.push(`- 计划起点钟面：${formatClock(plan.startClockMin)}（初始炉温 ${plan.startTemp}℃）`)
  lines.push(`- 实际结束钟面：${formatClock(compiled.endClockMin)}`)
  lines.push(`- 实际总历时：${formatDuration(compiled.totalMin)}`)
  lines.push(`- 方案状态：${compiled.valid ? '✅ 无冲突，时间轴闭合' : `⚠️ 存在 ${compiled.conflicts.filter((c) => c.severity === 'error').length} 处冲突，仅可作为本地草稿`}`)
  lines.push(`- 数据性质：${DISCLAIMER}`)
  lines.push('')

  if (!compiled.valid) {
    lines.push('> **草稿声明：本方案存在时间/温度冲突，不是一份算完的时间表。** 下表中冲突段的「实际起止」是按链式顺延的预览结果；请回到应用处理冲突后再导出正式时间表。')
    lines.push('')
    lines.push('## 冲突清单')
    for (const c of compiled.conflicts) {
      lines.push(`- [${c.severity === 'error' ? '错误' : '提醒'}] ${c.message}`)
    }
    lines.push('')
  }

  lines.push('## 分段时间表')
  lines.push('')
  lines.push('| # | 段 | 类型 | 目标温度 | 原来的填写口径 | 实际时长 | 实际速率 | 开始方式 / 锚点 | 实际开始钟面 | 实际结束钟面 | 状态 |')
  lines.push('|---|----|------|----------|----------------|----------|----------|------------------|--------------|--------------|------|')
  compiled.segments.forEach((cs, i) => {
    const s = cs.seg
    const kindName = s.kind === 'heat' ? '升温' : s.kind === 'hold' ? '保温' : '降温'
    const basis = basisText(s, cs.tempIn).replace(/\|/g, '／')
    const anchor = anchorText(s)
    const status = cs.issues.length
      ? cs.issues.some((c) => c.severity === 'error')
        ? '⚠️ 冲突'
        : '提醒'
      : '正常'
    lines.push(
      `| ${i + 1} | ${s.label || '未命名'} | ${kindName} | ${s.targetTemp}℃ | ${basis} | ${cs.duration.toFixed(1)} 分 | ${cs.effectiveRate.toFixed(2)} ℃/分 | ${anchor} | ${formatClock(cs.clock0)} | ${formatClock(cs.clock1)} | ${status} |`,
    )
  })
  lines.push('')

  // 等待区间（钟面锚点前的余量）也写明，避免实际起止对不上。
  const waits = compiled.items.filter((it): it is WaitItem => it.type === 'wait')
  if (waits.length) {
    lines.push('## 钟面锚点前的等待（余量吸收）')
    lines.push('')
    for (const w of waits) {
      lines.push(
        `- ${formatClock(plan.startClockMin + w.t0)} → ${formatClock(w.clockMin)} 等待 ${formatDuration(
          w.t1 - w.t0,
        )}（炉温保持 ${w.temp}℃），随后固定段准点开始。`,
      )
    }
    lines.push('')
  }

  lines.push('## 填写口径说明')
  lines.push('')
  lines.push('- 「按目标时间填写」：直接给定本段时长（分钟），速率 = 温差 ÷ 时长，为自动算出项。')
  lines.push('- 「按每分钟变化量填写」：直接给定升降速率（℃/分），时长 = 温差 ÷ 速率，为自动算出项。')
  lines.push('- 「跟上一段完成后开始」：本段起点 = 上一轨迹项（含等待）结束时刻，前段变长会整体后推。')
  lines.push('- 「固定钟面开始」：本段钉在指定钟面；前段提前完成时以等待吸收余量，前段越过该时刻则报冲突。')
  lines.push('')
  return lines.join('\n')
}

export function buildCsv(plan: Plan, compiled: CompiledPlan): string {
  const header = [
    '序号',
    '段名称',
    '类型',
    '目标温度(℃)',
    '填写口径',
    '填写值',
    '实际时长(分钟)',
    '实际速率(℃/分)',
    '开始方式',
    '锚点钟面',
    '实际开始钟面',
    '实际结束钟面',
    '状态',
  ]
  const rows = compiled.segments.map((cs, i) => {
    const s = cs.seg
    const kindName = s.kind === 'heat' ? '升温' : s.kind === 'hold' ? '保温' : '降温'
    const fillValue =
      s.kind === 'hold' || s.timingMode === 'duration' ? `${s.minutes} 分钟` : `${s.rate} ℃/分`
    const basis = s.kind === 'hold' ? '按目标时间(保温时长)' : s.timingMode === 'duration' ? '按目标时间' : '按每分钟变化量'
    return [
      i + 1,
      s.label || '未命名',
      kindName,
      s.targetTemp,
      basis,
      fillValue,
      cs.duration.toFixed(1),
      cs.effectiveRate.toFixed(2),
      s.anchorMode === 'clock' ? '固定钟面' : '接上一段',
      s.anchorMode === 'clock' ? formatClock(s.clockMin) : '',
      formatClock(cs.clock0),
      formatClock(cs.clock1),
      cs.issues.length ? (cs.issues.some((c) => c.severity === 'error') ? '冲突' : '提醒') : '正常',
    ]
  })
  const conflictNote = compiled.valid
    ? []
    : [`# 草稿：存在冲突，不是算完的时间表；冲突 ${compiled.conflicts.length} 处`]
  const escape = (v: unknown) => {
    const t = String(v)
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
  }
  return [
    `# ${DISCLAIMER}`,
    ...conflictNote,
    header.map(escape).join(','),
    ...rows.map((r) => r.map(escape).join(',')),
  ].join('\n')
}

export function downloadText(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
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

export function safeFilePart(name: string): string {
  return name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'kiln-schedule'
}
