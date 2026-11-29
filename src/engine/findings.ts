/**
 * 从规划结果 + 实测数据中提炼"需要人眼确认"的版式问题。
 *
 * 三类故障:
 *  - alt-overflow: 图片替代文案太长 (自然折行) 或确实超宽;
 *  - column-overflow: 双栏横向溢出;
 *  - button-wrap: 按钮文案在按钮内部换行。
 * 主动关闭图片本身不是故障, 只作为 note 记录其余波。
 *
 * 有浏览器实测时优先用实测行数, 没有时退回估算, 并在文案里注明来源。
 */

import type {
  Block,
  Finding,
  FindingCategory,
  LayoutPlan,
  WindowMeasurement,
} from './types'
import { blockLabel } from './labels'

export function blockHasImage(block: Block): boolean {
  return (
    (block.kind === 'note' || block.kind === 'invite-card' || block.kind === 'hero') &&
    block.image !== null
  )
}

export interface FindingContext {
  windowId: 'A' | 'B'
  windowLabel: string
  plan: LayoutPlan
  measurement?: WindowMeasurement
}

function findingId(windowId: string, key: string, blockId: string | null): string {
  return `${windowId}:${key}:${blockId ?? 'global'}`
}

function sourceText(measurement: WindowMeasurement | undefined): string {
  if (!measurement) return '版式估算'
  return measurement.source === 'dom' ? '浏览器实测' : '版式估算'
}

function getButtonLines(
  plan: LayoutPlan,
  measurement: WindowMeasurement | undefined,
  blockId: string,
): number | null {
  if (measurement) {
    const measured = measurement.blocks[blockId]?.buttonLabelLines
    if (measured !== undefined) return measured
  }
  const planned = plan.blocks.find((item) => item.block.id === blockId)
  return planned?.estimated.buttonLabelLines ?? null
}

export function computeFindings(context: FindingContext): Finding[] {
  const { plan, measurement, windowId, windowLabel } = context
  const findings: Finding[] = []
  const source = sourceText(measurement)

  for (const planned of plan.blocks) {
    const block = planned.block
    if (!planned.visible) continue

    // 替代文案: 只针对真正以 alt 占位的块。
    if (planned.imageMode === 'alt') {
      const measured = measurement?.blocks[block.id]
      const altLines = measured?.altLines ?? planned.estimated.altLines ?? 0
      const overflowPx = measured?.altOverflowPx ?? planned.estimated.altOverflowPx ?? 0
      const imageKey =
        (block.kind === 'note' || block.kind === 'invite-card' || block.kind === 'hero') &&
        block.image
          ? block.image.key
          : 'none'
      if (altLines > 1 || overflowPx > 0.5) {
        const genuinelyOver = overflowPx > 0.5
        const category: FindingCategory = {
          kind: 'alt-overflow',
          wrap: genuinelyOver ? 'overflow' : 'natural',
        }
        findings.push({
          id: findingId(windowId, `alt-${genuinelyOver ? 'over' : 'wrap'}`, block.id),
          // 自然折行是可接受的, 记为说明; 真正顶宽才记为问题。
          severity: genuinelyOver ? 'issue' : 'note',
          category,
          blockId: block.id,
          title: genuinelyOver
            ? `替代文案确实超宽 · ${blockLabel(block)}`
            : `替代文案自然折行 ${altLines} 行 · ${blockLabel(block)}`,
          detail: genuinelyOver
            ? `${source}: 图片被关闭后, 替代文案里有无法断行的长串, 超出可用宽度 ${round(overflowPx)}px (样图 ${imageKey}, ${windowLabel})。这类超宽会顶出栏位。`
            : `${source}: 图片被关闭后, 替代文案自然折成 ${altLines} 行, 没有超出栏宽 (样图 ${imageKey}, ${windowLabel})。这是可接受的自然折行, 不需要改文案。`,
        })
      }
    }

    // 按钮换行。
    if (block.kind === 'button') {
      const lines = getButtonLines(plan, measurement, block.id)
      if (lines !== null && lines > 1) {
        findings.push({
          id: findingId(windowId, 'button-wrap', block.id),
          severity: 'issue',
          category: { kind: 'button-wrap' },
          blockId: block.id,
          title: `按钮文案换行 ${lines} 行 · ${blockLabel(block)}`,
          detail: `${source}: 按钮文案在 ${windowId} 窗口 (正文宽 ${plan.bodyWidthPx}px) 下折成 ${lines} 行, 按钮外观被撑高 (${windowLabel})。`,
        })
      }
    }
  }

  // 双栏溢出: 优先用实测, 没有实测用几何规划。
  const overflow =
    measurement?.source === 'dom'
      ? Math.max(plan.columnOverflowPx, measurement.columnOverflowPx)
      : plan.columnOverflowPx
  if (overflow > 0.5) {
    const culprit = plan.blocks.find(
      (item) => item.block.kind === 'invite-card' && item.layoutHint === 'side-by-side',
    )
    findings.push({
      id: findingId(windowId, 'column-overflow', culprit?.block.id ?? null),
      severity: 'issue',
      category: { kind: 'column-overflow' },
      blockId: culprit?.block.id ?? null,
      title: `双栏横向溢出 ${round(overflow)}px`,
      detail: `${source}: 正文可用宽 ${plan.contentWidthPx}px, 并排所需宽度超出 ${round(overflow)}px, 右侧内容会顶出阅读窗口 (${windowLabel})。`,
    })
  }

  // 主动关闭图片: 作为 note, 明确不是版式故障。
  if (plan.env.rules.images === 'hide-active') {
    const affected = plan.blocks.filter((item) => blockHasImage(item.block))
    const vanished = affected.filter((item) => !item.visible)
    const details: string[] = []
    details.push(`${affected.length} 个版块原本含图片, 当前按"主动关闭图片"处理。`)
    if (vanished.length > 0) {
      details.push(
        `${vanished
          .map((item) => blockLabel(item.block))
          .join('、')} 在关闭图片且不展示替代文案时完全没有可读内容 —— 这是阅读选择的结果, 不算版式故障。`,
      )
    }
    findings.push({
      id: findingId(windowId, 'image-off', null),
      severity: 'note',
      category: { kind: 'image-off' },
      blockId: null,
      title: '主动关闭图片 (非版式故障)',
      detail: details.join(' '),
    })
  }

  return findings
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

export function issueCount(findings: readonly Finding[]): number {
  return findings.filter((item) => item.severity === 'issue').length
}

export function noteCount(findings: readonly Finding[]): number {
  return findings.filter((item) => item.severity === 'note').length
}

export function groupFindingsByBlock(
  findings: readonly Finding[],
): Map<string, Finding[]> {
  const map = new Map<string, Finding[]>()
  for (const finding of findings) {
    if (!finding.blockId) continue
    const list = map.get(finding.blockId) ?? []
    list.push(finding)
    map.set(finding.blockId, list)
  }
  return map
}
