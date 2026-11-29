import { describe, expect, it, beforeEach } from 'vitest'
import { mount } from './mount'
import { resetStoreForTests } from '../src/store'
import App from '../src/App.vue'

describe('App 冒烟测试', () => {
  beforeEach(() => {
    localStorage.clear()
    resetStoreForTests()
  })

  it('完整渲染四个页签并能切换到合并工作台', async () => {
    const { app, container, nextTick, click } = mount(App)
    await nextTick()

    expect(container.textContent).toContain('文件合并练习台')
    expect(container.textContent).toContain('看分支改动')
    expect(container.querySelectorAll('.tab')).toHaveLength(4)

    await click(container, '.tab:nth-child(2)')
    await nextTick()
    expect(container.textContent).toContain('合并工作台')
    // 练习一应有 4 个冲突块
    expect(container.querySelectorAll('.conflict-card')).toHaveLength(4)
    // 自动块数量 > 0
    expect(container.querySelectorAll('.auto-card').length).toBeGreaterThan(5)
    app.unmount()
  })

  it('在冲突块上选边后统计更新，最终确认生成结果', async () => {
    const { app, container, nextTick, click } = mount(App)
    await nextTick()
    await click(container, '.tab:nth-child(2)')
    await nextTick()

    // 逐个冲突选择 ours（delete-modify 中 ours 删除时按钮禁用，会跳过）
    const cards = [...container.querySelectorAll('.conflict-card')]
    for (const card of cards) {
      const btn = card.querySelector('.conflict-actions .btn:not(:disabled)') as HTMLButtonElement | null
      btn?.click()
      await nextTick()
    }
    // 至少解决了一部分
    expect(container.textContent).toContain('已解决')

    // 切到评审页
    await click(container, '.tab:nth-child(3)')
    await nextTick()
    const confirmBtn = container.querySelector('.confirm-bar .btn-primary') as HTMLButtonElement
    // 若仍有未解决，确认按钮应禁用
    if (confirmBtn.disabled) {
      expect(container.textContent).toContain('没有解决')
    } else {
      confirmBtn.click()
      await nextTick()
      expect(container.textContent).toContain('合并结果')
    }
    app.unmount()
  })

  it('切换练习后能看到对应假文档内容', async () => {
    const { app, container, nextTick, change } = mount(App)
    await nextTick()
    const select = container.querySelector('.exercise-select select') as HTMLSelectElement
    await change(select, 'runbook')
    await nextTick()
    expect(container.textContent).toContain('故障处理 Runbook')
    app.unmount()
  })
})
