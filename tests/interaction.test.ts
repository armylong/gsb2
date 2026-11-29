import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from './mount'
import { resetStoreForTests } from '../src/store'
import App from '../src/App.vue'

function click(el: Element | null | undefined): void {
  if (!el) throw new Error('click target missing')
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

function nextTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

describe('完整交互流程', () => {
  beforeEach(() => {
    localStorage.clear()
    resetStoreForTests()
  })

  it('解决全部冲突 → 确认生成结果 → 重挂载后决定与结果都恢复', async () => {
    let mounted = mount(App)
    await nextTick()
    click(mounted.container.querySelectorAll('.tab')[1])
    await nextTick()

    const cards = () => [...mounted.container.querySelectorAll('.conflict-card')]
    expect(cards()).toHaveLength(4)

    // 逐块点第一个可用的选边按钮
    for (const card of cards()) {
      const btn = card.querySelector('.conflict-actions .btn:not(:disabled)')
      click(btn)
      await nextTick()
    }
    expect(mounted.container.querySelectorAll('.decision-box')).toHaveLength(4)
    expect(mounted.container.textContent).toContain('所有冲突都已处理')

    // 评审页确认
    click(mounted.container.querySelectorAll('.tab')[2])
    await nextTick()
    expect(mounted.container.querySelectorAll('.placeholder-line')).toHaveLength(0)
    const confirmBtn = mounted.container.querySelector('.confirm-bar .btn-primary') as HTMLButtonElement
    expect(confirmBtn.disabled).toBe(false)
    click(confirmBtn)
    await nextTick()
    expect(mounted.container.textContent).toContain('合并结果（独立文件）')
    expect(mockedStorageHasResult()).toBe(true)

    // 重挂载（模拟刷新/离开再回来）
    mounted.app.unmount()
    mounted = mount(App)
    await nextTick()
    click(mounted.container.querySelectorAll('.tab')[1])
    await nextTick()
    expect(mounted.container.querySelectorAll('.decision-box')).toHaveLength(4)
    click(mounted.container.querySelectorAll('.tab')[3])
    await nextTick()
    expect(mounted.container.textContent).toContain('合并结果（独立文件）')
    mounted.app.unmount()
  })

  it('目标分支追加提交后：未受影响决定续用，过期决定标红重审', async () => {
    const { app, container } = mount(App)
    await nextTick()
    click(container.querySelectorAll('.tab')[1])
    await nextTick()

    for (const card of [...container.querySelectorAll('.conflict-card')]) {
      click(card.querySelector('.conflict-actions .btn:not(:disabled)'))
      await nextTick()
    }
    expect(container.querySelectorAll('.stale')).toHaveLength(0)

    // 打开 followup
    click(container.querySelector('.followup-toggle'))
    await nextTick()

    // B6 过期（卡片有 stale 样式 + 横幅），其余决定续用
    expect(container.querySelectorAll('.conflict-card.stale')).toHaveLength(1)
    expect(container.textContent).toContain('旧决定已过期，请重审')
    expect(container.querySelectorAll('.decision-box').length).toBe(3)
    // 新增段落 NEW-F 自动进入合并稿
    expect(container.textContent).toContain('发布检查清单')

    // 重新保存过期块后不再有 stale
    const staleCard = container.querySelector('.conflict-card.stale')
    click(staleCard?.querySelector('.conflict-actions .btn:not(:disabled)'))
    await nextTick()
    expect(container.querySelectorAll('.conflict-card.stale')).toHaveLength(0)
    app.unmount()
  })

  it('手工编辑保存后可反查来源段落；键盘 j/k 在未解决块之间移动', async () => {
    const { app, container } = mount(App)
    await nextTick()
    click(container.querySelectorAll('.tab')[1])
    await nextTick()

    const firstCard = container.querySelector('.conflict-card') as HTMLElement
    click(firstCard.querySelector('.conflict-actions .btn:nth-child(3)'))
    await nextTick()

    const textarea = firstCard.querySelector('textarea') as HTMLTextAreaElement
    expect(textarea).toBeTruthy()
    textarea.value = '手工融合后的第一段。\n\n手工融合后的第二段。'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    click(firstCard.querySelector('.editor-actions .btn-primary'))
    await nextTick()

    expect(firstCard.textContent).toContain('手工融合后的第一段。')
    expect(firstCard.textContent).toContain('反查来源')
    // 来源反查按钮存在（每侧一个）
    expect(firstCard.querySelectorAll('.provenance .link-btn').length).toBeGreaterThan(0)

    // 键盘导航：j 聚焦到下一个未解决块
    expect(container.querySelectorAll('.conflict-card.focused')).toHaveLength(0)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }))
    await nextTick()
    expect(container.querySelectorAll('.conflict-card.focused')).toHaveLength(1)
    const firstFocus = container.querySelector('.conflict-card.focused')?.id
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }))
    await nextTick()
    const secondFocus = container.querySelector('.conflict-card.focused')?.id
    expect(secondFocus).not.toBe(firstFocus)
    // k 回到上一个
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }))
    await nextTick()
    expect(container.querySelector('.conflict-card.focused')?.id).toBe(firstFocus)
    app.unmount()
  })

  it('评审页未解决占位可点回工作台对应冲突块', async () => {
    const { app, container } = mount(App)
    await nextTick()
    click(container.querySelectorAll('.tab')[2])
    await nextTick()

    const placeholder = container.querySelector('.placeholder-line') as HTMLElement
    expect(placeholder).toBeTruthy()
    click(placeholder)
    await nextTick()
    // 回到工作台且对应卡片被聚焦
    expect(container.querySelectorAll('.conflict-card.focused')).toHaveLength(1)
    app.unmount()
  })

  it('练习三的 delete-modify：删除侧按钮禁用，只能选修改侧或手工处理', async () => {
    const { app, container } = mount(App)
    await nextTick()
    const select = container.querySelector('.exercise-select select') as HTMLSelectElement
    select.value = 'runbook'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()

    click(container.querySelectorAll('.tab')[1])
    await nextTick()
    const card = container.querySelector('.conflict-card') as HTMLElement
    expect(card.textContent).toContain('一边删除、一边修改')
    const buttons = [...card.querySelectorAll('.conflict-actions .btn')] as HTMLButtonElement[]
    // 第一个选边按钮（ours 删除）禁用
    expect(buttons[0].disabled).toBe(true)
    expect(buttons[1].disabled).toBe(false)
    app.unmount()
  })
})

function mockedStorageHasResult(): boolean {
  const raw = localStorage.getItem('merge-practice:v1')
  return raw !== null && raw.includes('baseResult')
}
