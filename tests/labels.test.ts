import { describe, expect, it } from 'vitest'
import { WIDTH_PRESETS, widthPresetLabel } from '@/engine/themes'
import { blockLabel, ruleSummary, describePlacement } from '@/engine/labels'
import { noteDoc, inviteDoc } from '@/data/docs'
import { DEFAULT_RULES } from '@/state/workspace'

describe('widthPresetLabel', () => {
  it('精确命中预设时显示预设名', () => {
    expect(widthPresetLabel(320)).toBe('手机窄栏 320px')
    expect(widthPresetLabel(375)).toBe('手机常规 375px')
    expect(widthPresetLabel(640)).toBe('平板 640px')
    expect(widthPresetLabel(760)).toBe('桌面阅读窗 760px')
  })

  it('非预设宽度显示实际像素值', () => {
    expect(widthPresetLabel(501)).toBe('501px')
  })

  it('预设宽度唯一', () => {
    const widths = new Set(WIDTH_PRESETS.map((p) => p.widthPx))
    expect(widths.size).toBe(WIDTH_PRESETS.length)
  })
})

describe('labels', () => {
  it('版块标题回落到类型名', () => {
    const header = noteDoc.blocks[0]!
    expect(blockLabel(header)).toBe('社区书店 · 活动组')
    const empty = { ...header, sender: '' }
    expect(blockLabel(empty)).toBe('抬头')
  })

  it('落位说明覆盖三种状态', () => {
    expect(describePlacement({ status: 'rendered', y: 0, height: 1 })).toBe('正常显示')
    expect(describePlacement({ status: 'pushed', y: 0, height: 1, reason: '' })).toBe('下移至下方')
    expect(describePlacement({ status: 'hidden', reason: '' })).toBe('未展示')
  })

  it('规则摘要把每条规则说清楚', () => {
    const text = ruleSummary(DEFAULT_RULES)
    for (const part of ['认窗口字号', '只读行内', '显示图片', '窄栏堆叠', '无最低字号', '显示替代文案']) {
      expect(text).toContain(part)
    }
  })

  it('邀请函两栏标题可区分', () => {
    const cards = inviteDoc.blocks.filter((b) => b.kind === 'invite-card')
    expect(blockLabel(cards[0]!)).toBe('主会场')
    expect(blockLabel(cards[1]!)).toBe('茶歇区')
  })
})
