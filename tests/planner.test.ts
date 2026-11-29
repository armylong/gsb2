import { describe, expect, it } from 'vitest'
import { planLayout } from '@/engine/planner'
import { themeFor } from '@/engine/themes'
import { ctaDoc, inviteDoc, noteDoc } from '@/data/docs'
import type { ReadingEnv, ReadingRules } from '@/engine/types'
import { DEFAULT_RULES } from '@/state/workspace'

function env(overrides: Partial<ReadingEnv> & { rules?: Partial<ReadingRules> }): ReadingEnv {
  return {
    id: 'A',
    bodyWidthPx: 375,
    baseFontSizePx: 16,
    theme: 'paper',
    ...overrides,
    rules: { ...DEFAULT_RULES, ...overrides.rules },
  }
}

function plan(doc = noteDoc, reading = env({})) {
  return planLayout({ doc, env: reading, theme: themeFor(reading.theme), revision: 0 })
}

describe('planLayout: 规则解释', () => {
  it('不认外层字号时, 外层字号不参与排版', () => {
    const trust = plan(noteDoc, env({ baseFontSizePx: 16, rules: { trustOuterFontSize: true } }))
    const ignore = plan(noteDoc, env({ baseFontSizePx: 16, rules: { trustOuterFontSize: false } }))
    // noteDoc 外层是 14px; 认外层时应按 14px 排。
    expect(trust.baseFontPx).toBe(14)
    expect(ignore.baseFontPx).toBe(16)
  })

  it('不认外层字号时, 跟随外层的块记录一条字号后备', () => {
    const result = plan(noteDoc, env({ baseFontSizePx: 16, rules: { trustOuterFontSize: false } }))
    const header = result.blocks.find((item) => item.block.id === 'note-header')
    expect(header?.fallbacks.some((item) => item.kind === 'font-size')).toBe(true)
  })

  it('只读行内底色: 没有行内底色的块按透明处理并记录后备', () => {
    const result = plan(
      noteDoc,
      env({ rules: { backgroundSource: 'inline-only' } }),
    )
    const second = result.blocks.find((item) => item.block.id === 'note-2')
    expect(second?.background).toBe('transparent')
    expect(second?.fallbacks.some((item) => item.kind === 'background')).toBe(true)
  })

  it('只认外层: 行内底色被忽略', () => {
    const result = plan(noteDoc, env({ rules: { backgroundSource: 'outer-only' } }))
    const first = result.blocks.find((item) => item.block.id === 'note-1')
    expect(first?.background).toBe(noteDoc.outerBackground)
    expect(first?.fallbacks.some((item) => item.kind === 'background')).toBe(true)
  })

  it('关闭图片且不展示替代文案时, 纯图片块完全不可见', () => {
    const result = plan(
      ctaDoc,
      env({
        rules: {
          images: 'hide-active',
          showImageAltWhenHidden: false,
        },
      }),
    )
    const hero = result.blocks.find((item) => item.block.id === 'cta-hero')
    expect(hero?.visible).toBe(false)
    expect(hero?.placement.status).toBe('hidden')
  })

  it('关闭图片但展示替代文案时, 图片位置由 alt 占据', () => {
    const result = plan(
      ctaDoc,
      env({ rules: { images: 'hide-active', showImageAltWhenHidden: true } }),
    )
    const hero = result.blocks.find((item) => item.block.id === 'cta-hero')
    expect(hero?.visible).toBe(true)
    expect(hero?.imageMode).toBe('alt')
    expect(hero?.fallbacks.some((item) => item.kind === 'alt-text')).toBe(true)
  })
})

describe('planLayout: 双栏', () => {
  it('窄栏堆叠时第二栏标记为下移', () => {
    const result = plan(
      inviteDoc,
      env({ bodyWidthPx: 320, rules: { stackColumnsOnNarrow: true } }),
    )
    const right = result.blocks.find((item) => item.block.id === 'invite-right')
    expect(right?.placement.status).toBe('pushed')
    expect(right?.layoutHint).toBe('stacked-second')
    const left = result.blocks.find((item) => item.block.id === 'invite-left')
    expect(left?.layoutHint).toBe('flow')
    // 第二栏应排在左栏下方。
    expect(right!.topPx).toBeGreaterThan(left!.topPx)
  })

  it('窄栏不堆叠时报告横向溢出', () => {
    const result = plan(
      inviteDoc,
      env({ bodyWidthPx: 320, rules: { stackColumnsOnNarrow: false } }),
    )
    // 内容宽 320-36=284, 两栏 300+12+300=612
    expect(result.columnOverflowPx).toBe(612 - 284)
    const right = result.blocks.find((item) => item.block.id === 'invite-right')
    expect(right?.layoutHint).toBe('side-by-side')
  })

  it('宽窗口下两栏并排且无溢出', () => {
    const result = plan(
      inviteDoc,
      env({ bodyWidthPx: 760, rules: { stackColumnsOnNarrow: false } }),
    )
    expect(result.columnOverflowPx).toBe(0)
    const left = result.blocks.find((item) => item.block.id === 'invite-left')
    const right = result.blocks.find((item) => item.block.id === 'invite-right')
    expect(left?.topPx).toBe(right?.topPx)
    expect(right!.xPx).toBeGreaterThan(left!.xPx)
  })

  it('遮罩左栏后右栏回落到整行, 不留下半行', () => {
    const result = planLayout({
      doc: inviteDoc,
      env: env({ bodyWidthPx: 760, rules: { stackColumnsOnNarrow: false } }),
      theme: themeFor('paper'),
      revision: 0,
      hiddenBlockIds: new Set(['invite-left']),
    })
    const left = result.blocks.find((item) => item.block.id === 'invite-left')
    const right = result.blocks.find((item) => item.block.id === 'invite-right')
    expect(left?.visible).toBe(false)
    expect(right?.layoutHint).toBe('flow')
    expect(right!.xPx).toBe(18)
  })
})

describe('planLayout: 窄栏与按钮', () => {
  it('16px 最低字号只在窄栏生效', () => {
    const narrow = plan(noteDoc, env({ bodyWidthPx: 320, baseFontSizePx: 13, rules: { narrowMinFontScale: true } }))
    const wide = plan(noteDoc, env({ bodyWidthPx: 760, baseFontSizePx: 13, rules: { narrowMinFontScale: true } }))
    expect(narrow.baseFontPx).toBe(16)
    expect(wide.baseFontPx).toBe(13)
  })

  it('按钮在窄栏下折行, 宽窗口下单行', () => {
    const narrow = plan(
      ctaDoc,
      env({ bodyWidthPx: 320, baseFontSizePx: 16, rules: { trustOuterFontSize: true } }),
    )
    const wide = plan(
      ctaDoc,
      env({ bodyWidthPx: 760, baseFontSizePx: 16, rules: { trustOuterFontSize: true } }),
    )
    const narrowButton = narrow.blocks.find((item) => item.block.id === 'cta-button')
    const wideButton = wide.blocks.find((item) => item.block.id === 'cta-button')
    expect(narrowButton?.estimated.buttonLabelLines ?? 1).toBeGreaterThan(1)
    expect(wideButton?.estimated.buttonLabelLines).toBe(1)
  })

  it('未展示的块不占位, 后面的块会接替位置', () => {
    const visiblePlan = plan(noteDoc, env({}))
    const hiddenPlan = planLayout({
      doc: noteDoc,
      env: env({}),
      theme: themeFor('paper'),
      revision: 0,
      hiddenBlockIds: new Set(['note-2']),
    })
    const before = visiblePlan.blocks.find((item) => item.block.id === 'note-3')
    const after = hiddenPlan.blocks.find((item) => item.block.id === 'note-3')
    expect(after!.topPx).toBeLessThan(before!.topPx)
  })
})

describe('planLayout: 签名', () => {
  it('宽度/字号/规则/修订号变化都会改变签名', () => {
    const base = plan(noteDoc, env({}))
    const wider = plan(noteDoc, env({ bodyWidthPx: 380 }))
    const biggerFont = plan(noteDoc, env({ baseFontSizePx: 18 }))
    const ruleChange = plan(noteDoc, env({ rules: { images: 'hide-active' } }))
    const revisions = new Set([
      base.signature,
      wider.signature,
      biggerFont.signature,
      ruleChange.signature,
      planLayout({ doc: noteDoc, env: env({}), theme: themeFor('paper'), revision: 1 }).signature,
    ])
    expect(revisions.size).toBe(5)
  })

  it('同一输入重复计算签名稳定', () => {
    expect(plan(noteDoc, env({})).signature).toBe(plan(noteDoc, env({})).signature)
  })
})
