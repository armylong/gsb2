import { describe, expect, it } from 'vitest'
import { createWorkspace } from '@/state/workspace'
import { planLayout } from '@/engine/planner'
import { themeFor } from '@/engine/themes'
import { measureText } from '@/engine/text'
import { computeFindings } from '@/engine/findings'
import { buildReport, fallbackMeasurement } from '@/engine/report'
import type { WindowMeasurement } from '@/engine/types'

function estimate(plan: ReturnType<typeof planLayout>): WindowMeasurement {
  return fallbackMeasurement(plan)
}

describe('工作区: 修改稿与原稿', () => {
  it('编辑字段会推进修订号并留下撤销点', () => {
    const ws = createWorkspace()
    expect(ws.canUndo.value).toBe(false)
    ws.editField('note-2', 'imageAlt', '一段更长的替代文案')
    expect(ws.revision.value).toBe(1)
    expect(ws.canUndo.value).toBe(true)
    expect(ws.hasDraftChanges.value).toBe(true)
  })

  it('撤回后修改稿与宿主的排版计划都回到原稿', () => {
    const ws = createWorkspace()
    const originalSignature = ws.plans.value.B.signature
    ws.editField('note-2', 'imageAlt', '超长的替代文案内容')
    const editedSignature = ws.plans.value.B.signature
    expect(editedSignature).not.toBe(originalSignature)
    ws.undo()
    expect(ws.draft.value.blocks.find((b) => b.id === 'note-2')?.imageAlt).toBe(
      ws.original.value.blocks.find((b) => b.id === 'note-2')?.imageAlt,
    )
    expect(ws.hasDraftChanges.value).toBe(false)
  })

  it('改一处替代文案后, 只有引用修改稿的窗口重排', () => {
    const ws = createWorkspace()
    // A 用原稿, B 用修改稿 (默认)。
    const aBefore = ws.plans.value.A.signature
    const bBefore = ws.plans.value.B.signature
    ws.editField('note-2', 'imageAlt', '图片关闭后非常长的一段替代说明文字, 会折很多行')
    expect(ws.plans.value.A.signature).toBe(aBefore)
    expect(ws.plans.value.B.signature).not.toBe(bBefore)
  })

  it('替换样图同样进入撤销链', () => {
    const ws = createWorkspace()
    expect(ws.setBlockImage('note-1', 'noteStampAlt')).toBe(true)
    expect(ws.draft.value.blocks.find((b) => b.id === 'note-1')?.image?.key).toBe('note-stamp-alt')
    ws.undo()
    expect(ws.draft.value.blocks.find((b) => b.id === 'note-1')?.image?.key).toBe('note-stamp')
  })
})

describe('工作区: 测量签名隔离', () => {
  it('签名不一致的测量会被拒绝, 不会串用旧数据', () => {
    const ws = createWorkspace()
    const planA = ws.plans.value.A
    const stale: WindowMeasurement = {
      signature: 'stale-signature',
      source: 'dom',
      blocks: {},
      columnOverflowPx: 0,
    }
    expect(ws.storeMeasurement('A', stale)).toBe(false)
    expect(ws.measurementFor('A')).toBeNull()

    const fresh = estimate(planA)
    expect(ws.storeMeasurement('A', fresh)).toBe(true)
    expect(ws.measurementFor('A')).not.toBeNull()

    // 改变条件后, 旧测量立即失效。
    ws.setWindowWidth('A', 700)
    expect(ws.measurementFor('A')).toBeNull()
  })

  it('A 窗的测量不会被 B 窗采用', () => {
    const ws = createWorkspace()
    const measurementA = estimate(ws.plans.value.A)
    expect(ws.storeMeasurement('B', measurementA)).toBe(false)
  })
})

describe('工作区: 遮罩与选择', () => {
  it('遮罩版块后选择保持不变, 位置由后续版块接替', () => {
    const ws = createWorkspace()
    ws.selectBlock('note-2')
    const before = ws.plans.value.A.blocks.find((b) => b.block.id === 'note-3')?.topPx
    ws.toggleBlockHidden('note-2')
    expect(ws.selectedBlockId.value).toBe('note-2')
    expect(ws.plans.value.A.blocks.find((b) => b.block.id === 'note-2')?.visible).toBe(false)
    const after = ws.plans.value.A.blocks.find((b) => b.block.id === 'note-3')?.topPx
    expect(after).toBeLessThan(before ?? 0)
  })

  it('两个窗口都保留同一块的位置记录 (即使一个窗口未展示)', () => {
    const ws = createWorkspace()
    ws.setRule('B', 'images', 'hide-active')
    ws.setRule('B', 'showImageAltWhenHidden', false)
    ws.selectDoc('doc-cta')
    const planB = ws.plans.value.B
    const hero = planB.blocks.find((b) => b.block.id === 'cta-hero')
    expect(hero?.visible).toBe(false)
    // 位置记录仍然存在。
    expect(hero).toBeDefined()
  })
})

describe('findings', () => {
  it('替代文案自然折行与确实超宽分开归类', () => {
    const natural = measureText('这是会自然折行的说明文字', { maxWidthPx: 90, fontPx: 16 })
    const over = measureText('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', { maxWidthPx: 60, fontPx: 16 })
    expect(natural.overflowPx).toBe(0)
    expect(over.overflowPx).toBeGreaterThan(0)
  })

  it('主动关闭图片只记说明, 不记问题', () => {
    const ws = createWorkspace()
    ws.setRule('A', 'images', 'hide-active')
    const plan = ws.plans.value.A
    const findings = computeFindings({
      windowId: 'A',
      windowLabel: 'A 窗',
      plan,
      measurement: estimate(plan),
    })
    const imageOff = findings.find((f) => f.category.kind === 'image-off')
    expect(imageOff?.severity).toBe('note')
    expect(findings.some((f) => f.severity === 'issue' && f.category.kind === 'image-off')).toBe(
      false,
    )
  })

  it('按钮换行会被报为问题', () => {
    const ws = createWorkspace()
    ws.selectDoc('doc-cta')
    ws.setWindowWidth('A', 320)
    ws.setRule('A', 'trustOuterFontSize', true)
    const plan = ws.plans.value.A
    const findings = computeFindings({
      windowId: 'A',
      windowLabel: 'A 窗',
      plan,
      measurement: estimate(plan),
    })
    expect(findings.some((f) => f.category.kind === 'button-wrap')).toBe(true)
  })
})

describe('report', () => {
  it('核对单包含两个窗口、每块位置与后备说明', () => {
    const ws = createWorkspace()
    ws.selectDoc('doc-invite')
    ws.setWindowWidth('B', 320)
    ws.setRule('B', 'stackColumnsOnNarrow', false)
    ws.setRule('B', 'images', 'hide-active')
    const report = buildReport({
      title: '核对单',
      modeLabel: '双窗对照',
      revision: ws.revision.value,
      doc: ws.draft.value,
      windows: [
        {
          windowId: 'A',
          sourceLabel: '原稿',
          plan: ws.plans.value.A,
          measurement: estimate(ws.plans.value.A),
          hiddenBlockIds: new Set(),
        },
        {
          windowId: 'B',
          sourceLabel: '修改稿',
          plan: ws.plans.value.B,
          measurement: estimate(ws.plans.value.B),
          hiddenBlockIds: new Set(),
        },
      ],
    })
    expect(report.windows).toHaveLength(2)
    expect(report.windows[1]!.plan.columnOverflowPx).toBeGreaterThan(0)
    const right = report.windows[1]!.rows.find((row) => row.blockId === 'invite-right')
    expect(right?.widthPx).toBe(300)
    expect(report.comparison.length).toBe(ws.draft.value.blocks.length)
  })

  it('导出核对的静态快照用的计划与报告一致 (同一签名)', () => {
    const ws = createWorkspace()
    const plan = ws.plans.value.A
    const measurement = fallbackMeasurement(plan)
    expect(measurement.signature).toBe(plan.signature)
  })
})

describe('主题与预设', () => {
  it('换主题会改变签名 (不同环境不共用测量)', () => {
    const ws = createWorkspace()
    const before = ws.plans.value.A.signature
    ws.setWindowTheme('A', 'ink')
    expect(ws.plans.value.A.signature).not.toBe(before)
    expect(themeFor('ink').key).toBe('ink')
  })
})
