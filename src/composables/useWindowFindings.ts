import { computed, type ComputedRef } from 'vue'
import type { Finding, LayoutPlan, WindowMeasurement } from '@/engine/types'
import { computeFindings } from '@/engine/findings'
import type { WindowConfig } from '@/state/workspace'

export interface WindowIssueSet {
  findings: Finding[]
  issues: Finding[]
  notes: Finding[]
  byBlock: Map<string, Finding[]>
  columnOverflowPx: number
}

/**
 * 单个窗口的故障集合。
 *
 * 测量带着签名, 窗口条件一变 computed 就会重算; 未测量时用规划估算,
 * 因此不会出现"预览已经重排、结论还是上一套数据"。
 */
export function useWindowFindings(
  getConfig: () => WindowConfig,
  getPlan: () => LayoutPlan,
  getMeasurement: () => WindowMeasurement | null,
): ComputedRef<WindowIssueSet> {
  return computed(() => {
    const config = getConfig()
    const plan = getPlan()
    const measurement = getMeasurement()
    const windowLabel = configLabel(config)
    const findings = computeFindings({
      windowId: config.id,
      windowLabel,
      plan,
      measurement: measurement ?? undefined,
    })
    const byBlock = new Map<string, Finding[]>()
    for (const finding of findings) {
      if (!finding.blockId) continue
      byBlock.set(finding.blockId, [...(byBlock.get(finding.blockId) ?? []), finding])
    }
    return {
      findings,
      issues: findings.filter((item) => item.severity === 'issue'),
      notes: findings.filter((item) => item.severity === 'note'),
      byBlock,
      columnOverflowPx:
        measurement?.source === 'dom'
          ? Math.max(plan.columnOverflowPx, measurement.columnOverflowPx)
          : plan.columnOverflowPx,
    }
  })
}

export function configLabel(config: WindowConfig): string {
  const base = config.source === 'original' ? '原稿' : '修改稿'
  return `${config.id} 窗 · ${base} · ${config.env.bodyWidthPx}px · ${config.env.baseFontSizePx}px`
}
