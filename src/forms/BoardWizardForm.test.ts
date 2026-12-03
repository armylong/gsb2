import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import BoardWizardForm from './BoardWizardForm.vue'

// 异步检查立即返回，组件集成测试专注导航与渲染链路
vi.mock('../mock/localChecks', () => ({
  mockCodeUniqueness: vi.fn(async (code: string) => ({ occupied: code === 'ZB-2026', code })),
  mockCaptionProofread: vi.fn(async (text: string) => ({
    ok: !text.includes('待定'),
    hit: text.includes('待定') ? '待定' : null,
    text,
  })),
}))

const tick = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

function summaryItemByText(wrapper: ReturnType<typeof mount>, fragment: string) {
  return wrapper.findAll('.error-summary__item').find((b) => b.text().includes(fragment))
}

describe('BoardWizardForm 组件集成', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="mount-root"></div>'
  })

  it('提交后摘要集中列出问题；点击条目自动回步/展开并聚焦；图注重排后身份不失', async () => {
    const wrapper = mount(BoardWizardForm, { attachTo: '#mount-root' })
    await flushPromises()

    // 先进入第 2 步，再提交（也可直接触发 form submit）
    const nextStepBtn = wrapper.findAll('button').find((b) => b.text().includes('下一步'))
    expect(nextStepBtn).toBeTruthy()
    await nextStepBtn!.trigger('click')
    await tick()

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await tick(60)

    // 摘要出现，且明确点名图注 2 / 图注 3
    expect(wrapper.find('.error-summary').exists()).toBe(true)
    const summaryText = wrapper.find('.error-summary').text()
    expect(summaryText).toContain('图注 2')
    expect(summaryText).toContain('图注 3')
    expect(summaryText).toContain('通栏主标语')
    expect(summaryText).toContain('DPI')

    // 提交后焦点在摘要标题
    expect(document.activeElement?.id).toBe('error-summary-title')

    // 点击第 1 步的标题问题 → 自动切回第 1 步并聚焦标题输入
    const titleItem = summaryItemByText(wrapper, '展板标题至少 6 个字符')
    await titleItem!.trigger('click')
    await flushPromises()
    await tick(60)
    expect(document.activeElement?.id).toBe('wz-title')
    expect(wrapper.find('#wz-title').exists()).toBe(true)

    // 再点图注 2（空）问题 → 回到第 2 步、展开图片折叠区、聚焦 cap_demo_b
    const emptyCaptionItem = summaryItemByText(wrapper, '图注 2 的文字内容不能为空')
    await emptyCaptionItem!.trigger('click')
    await flushPromises()
    await tick(80)
    expect(document.activeElement?.id).toBe('cap-text-cap_demo_b')
    const imagesPanel = document.getElementById('wizard-images-panel')
    expect(imagesPanel?.parentElement?.classList.contains('is-open')).toBe(true)

    // 交换图注 2 与图注 3（点图注 2 的「下移」）
    const moveDown = wrapper.find('button[aria-label="下移图注 2"]')
    await moveDown.trigger('click')
    await flushPromises()
    await tick(60)

    // 重排后：待定那条（uid cap_demo_c）的展示序号变为图注 2
    const proofItem = summaryItemByText(wrapper, '含占位/待定字样')
    expect(proofItem).toBeTruthy()
    expect(proofItem!.text()).toContain('图注 2')
    // 空图注（cap_demo_b）现在是图注 3
    const emptyItemAfter = summaryItemByText(wrapper, '文字内容不能为空')
    expect(emptyItemAfter!.text()).toContain('图注 3')

    // 点击重排后的待定条目 → 仍聚焦 cap_demo_c（稳定身份，而非当前第 2 行的别的输入）
    await proofItem!.trigger('click')
    await flushPromises()
    await tick(80)
    expect(document.activeElement?.id).toBe('cap-text-cap_demo_c')

    wrapper.unmount()
  })

  it('选择非通栏版面后条件标语字段消失，切回通栏又出现', async () => {
    const wrapper = mount(BoardWizardForm, { attachTo: '#mount-root' })
    await flushPromises()

    const radioByValue = (value: string) =>
      wrapper
        .findAll('input[type="radio"]')
        .find((r) => (r.element as HTMLInputElement).value === value)!

    const clickButtonWithText = async (text: string): Promise<void> => {
      const btn = wrapper.findAll('button').find((b) => b.text().includes(text))!
      await btn.trigger('click')
      await flushPromises()
      await tick()
    }

    // 初始草稿是 banner；先在第 1 步改成竖版
    await radioByValue('portrait').trigger('change')
    await flushPromises()
    // 进入第 2 步：通栏标语字段不应出现，显示说明占位
    await clickButtonWithText('下一步')
    expect(wrapper.find('#wz-slogan').exists()).toBe(false)
    expect(wrapper.text()).toContain('不需要通栏标语')

    // 回第 1 步切回长条通栏，再进第 2 步：必填标语出现
    await clickButtonWithText('上一步')
    await radioByValue('banner').trigger('change')
    await flushPromises()
    await clickButtonWithText('下一步')
    expect(wrapper.find('#wz-slogan').exists()).toBe(true)

    wrapper.unmount()
  })
})
