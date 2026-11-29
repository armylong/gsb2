import { describe, expect, it } from 'vitest'
import { renderChecklistHtml } from '@/engine/checklist'
import { buildReport, fallbackMeasurement } from '@/engine/report'
import { planLayout } from '@/engine/planner'
import { themeFor } from '@/engine/themes'
import { MAIL_CSS } from '@/styles/mailStyles'
import { DEFAULT_RULES } from '@/state/workspace'
import { noteDoc } from '@/data/docs'
import type { ReadingEnv } from '@/engine/types'

function env(id: 'A' | 'B', width: number, images: 'show' | 'hide-active' = 'hide-active'): ReadingEnv {
  return {
    id,
    bodyWidthPx: width,
    baseFontSizePx: 16,
    theme: 'paper',
    rules: { ...DEFAULT_RULES, images },
  }
}

describe('核对单导出 (无浏览器)', () => {
  it('生成的 HTML 自带样式、内联图片, 不含外链或脚本', async () => {
    const readingA = env('A', 320, 'show')
    const readingB = env('B', 640, 'hide-active')
    const planA = planLayout({ doc: noteDoc, env: readingA, theme: themeFor('paper'), revision: 0 })
    const planB = planLayout({ doc: noteDoc, env: readingB, theme: themeFor('paper'), revision: 2 })
    const report = buildReport({
      title: '导出测试',
      modeLabel: '双窗对照',
      revision: 2,
      doc: noteDoc,
      windows: [
        {
          windowId: 'A',
          sourceLabel: '原稿',
          plan: planA,
          measurement: fallbackMeasurement(planA),
          hiddenBlockIds: new Set(),
        },
        {
          windowId: 'B',
          sourceLabel: '修改稿',
          plan: planB,
          measurement: fallbackMeasurement(planB),
          hiddenBlockIds: new Set(['note-1']),
        },
      ],
    })
    const html = await renderChecklistHtml(report, { mailCss: MAIL_CSS })

    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('正文宽度')
    expect(html).toContain('版块位置清单')
    expect(html).toContain('两窗对照')
    expect(html).toContain('.mail-body')
    // 图片全部内联。
    expect(html).toContain('data:image/svg+xml')
    // 不引用外部资源, 不包含脚本。
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/https?:\/\/(?!example\.invalid)/)
    expect(html).not.toMatch(/<link\b/i)
  })

  it('隐藏版块仍出现在位置清单, 并明确标注未展示', async () => {
    const plan = planLayout({
      doc: noteDoc,
      env: env('A', 375),
      theme: themeFor('paper'),
      revision: 0,
      hiddenBlockIds: new Set(['note-2']),
    })
    const report = buildReport({
      title: '隐藏版块',
      modeLabel: '单窗',
      revision: 0,
      doc: noteDoc,
      windows: [
        {
          windowId: 'A',
          sourceLabel: '原稿',
          plan,
          measurement: fallbackMeasurement(plan),
          hiddenBlockIds: new Set(['note-2']),
        },
      ],
    })
    const row = report.windows[0]!.rows.find((item) => item.blockId === 'note-2')
    expect(row?.placement.status).toBe('hidden')
    expect(row?.hiddenInPreview).toBe(true)
    const html = await renderChecklistHtml(report, { mailCss: MAIL_CSS })
    expect(html).toContain('note-2')
    expect(html).toContain('未展示')
  })

  it('HTML 转义恶意文案', async () => {
    const doc = structuredClone(noteDoc)
    const first = doc.blocks[1]
    if (first && first.kind === 'note') {
      first.title = '<img src=x onerror=alert(1)>'
    }
    const reading = env('A', 375)
    const plan = planLayout({ doc, env: reading, theme: themeFor('paper'), revision: 0 })
    const report = buildReport({
      title: '<script>alert(1)</script>',
      modeLabel: '转义',
      revision: 0,
      doc,
      windows: [
        {
          windowId: 'A',
          sourceLabel: '原稿',
          plan,
          measurement: fallbackMeasurement(plan),
          hiddenBlockIds: new Set(),
        },
      ],
    })
    const html = await renderChecklistHtml(report, { mailCss: MAIL_CSS })
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).not.toContain('<img src=x onerror=alert(1)>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})
