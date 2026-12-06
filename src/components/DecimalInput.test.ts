import { describe, expect, it, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import DecimalInput from './DecimalInput.vue'
import type { InputStatePayload } from './types'

function mountInput(props: Record<string, unknown> = {}) {
  const wrapper = mount(DecimalInput, {
    props: {
      modelValue: null,
      name: 'f1',
      precision: 2,
      min: '-100',
      max: '100',
      step: '0.01',
      ...props,
    },
    attachTo: document.body,
  })
  const input = wrapper.get('input').element as HTMLInputElement
  return { wrapper, input }
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  // jsdom 没有完整输入事件链, 直接设值并派发 input
  input.focus()
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await Promise.resolve()
}

function lastState(wrapper: ReturnType<typeof mount>): InputStatePayload {
  const events = wrapper.emitted('state') as InputStatePayload[][] | undefined
  if (!events || events.length === 0) throw new Error('no state event')
  return events[events.length - 1][0]
}

describe('DecimalInput 组件', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('初始 null 渲染为空, 状态 empty', () => {
    const { wrapper, input } = mountInput()
    expect(input.value).toBe('')
    expect(lastState(wrapper).code).toBe('empty')
  })

  it('外部规范值初始渲染为带分组的失焦规范态', async () => {
    const { input } = mountInput({ modelValue: '1234.5' })
    await Promise.resolve()
    expect(input.value).toBe('1,234.5')
  })

  it('逗号习惯下初始渲染用逗号小数符与点分组', async () => {
    const { input } = mountInput({ modelValue: '1234.5', locale: 'comma' })
    await Promise.resolve()
    expect(input.value).toBe('1.234,5')
  })

  it('敲键过程中负号/分隔符/末尾零不会被吞掉', async () => {
    const { wrapper, input } = mountInput()

    await typeInto(input, '-')
    expect(input.value).toBe('-')
    expect(lastState(wrapper).code).toBe('incomplete')

    await typeInto(input, '-.')
    expect(input.value).toBe('-.')
    expect(lastState(wrapper).code).toBe('incomplete')

    await typeInto(input, '-.5')
    expect(lastState(wrapper).code).toBe('ok')

    await typeInto(input, '-.50')
    expect(input.value).toBe('-.50')
    expect(lastState(wrapper).code).toBe('ok')
  })

  it('敲键时不弹歧义, 直接信任当前 locale', async () => {
    const { wrapper, input } = mountInput()
    await typeInto(input, '1.234')
    expect(wrapper.find('.decimal-input__ambiguity').exists()).toBe(false)
    expect(lastState(wrapper).code).toBe('precision')
  })

  it('粘贴 1.234 到点习惯输入框触发歧义并保留原文', async () => {
    const { wrapper, input } = mountInput()
    input.focus()
    const dt = new DataTransfer()
    dt.setData('text/plain', '1.234')
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()

    expect(input.value).toBe('1.234')
    const panel = wrapper.find('.decimal-input__ambiguity')
    expect(panel.exists()).toBe(true)
    expect(lastState(wrapper).code).toBe('ambiguous')
    // 歧义未决期间不产生新的数值提交
    const updates = wrapper.emitted('update:modelValue') ?? []
    expect(updates.every((u) => u[0] === null)).toBe(true)

    // 选择第二种解释(1234)
    const buttons = wrapper.findAll('.ambiguity-btn')
    expect(buttons.length).toBe(3) // 两个解释 + 保留原文
    await buttons[1].trigger('mousedown')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.decimal-input__ambiguity').exists()).toBe(false)
    const updates2 = wrapper.emitted('update:modelValue')
    expect(updates2?.[updates2.length - 1]).toEqual(['1234'])
  })

  it('粘贴含 NBSP 的文本正确解析', async () => {
    const { wrapper, input } = mountInput({ max: null })
    const dt = new DataTransfer()
    dt.setData('text/plain', '1 234.56')
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    await wrapper.vm.$nextTick()
    const updates = wrapper.emitted('update:modelValue')
    expect(updates?.[updates.length - 1]).toEqual(['1234.56'])
    expect(lastState(wrapper).code).toBe('ok')
  })

  it('失焦显示规范分组值, 聚焦回到无分组可编辑文本', async () => {
    const { wrapper, input } = mountInput({ modelValue: '1234.5' })
    await wrapper.vm.$nextTick()
    expect(input.value).toBe('1,234.5')

    input.dispatchEvent(new FocusEvent('focus'))
    await wrapper.vm.$nextTick()
    expect(input.value).toBe('1234.5')

    input.dispatchEvent(new FocusEvent('blur'))
    await wrapper.vm.$nextTick()
    expect(input.value).toBe('1,234.5')
  })

  it('↑/↓ 键盘微调走步长并可跨零往返', async () => {
    const { wrapper, input } = mountInput({ modelValue: '0.02', step: '0.01' })
    await Promise.resolve()
    input.focus()

    const press = (key: string) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))

    // 0.02 -> 0.01 -> 0
    press('ArrowDown')
    press('ArrowDown')
    await wrapper.vm.$nextTick()
    let updates = wrapper.emitted('update:modelValue')
    expect(updates?.[updates.length - 1]).toEqual(['0'])

    // 跨过零点 -> -0.01
    press('ArrowDown')
    await wrapper.vm.$nextTick()
    updates = wrapper.emitted('update:modelValue')
    expect(updates?.[updates.length - 1]).toEqual(['-0.01'])

    // 反向两次: -0.01 -> 0 -> 0.01, 再一次回到起点 0.02
    press('ArrowUp')
    press('ArrowUp')
    press('ArrowUp')
    await wrapper.vm.$nextTick()
    updates = wrapper.emitted('update:modelValue')
    // -0.01 加 3 个 0.01 = 0.02
    expect(updates?.[updates.length - 1]).toEqual(['0.02'])
  })

  it('超精度/超范围/步长不合产生不同状态码', async () => {
    const { wrapper, input } = mountInput()

    await typeInto(input, '1.234')
    expect(lastState(wrapper).code).toBe('precision')

    await typeInto(input, '200')
    expect(lastState(wrapper).code).toBe('range')

    await typeInto(input, '0.015')
    expect(lastState(wrapper).code).toBe('precision') // 精度先拦截, 换成 3 位精度配置
  })

  it('放宽精度后步长错误单独可见', async () => {
    const { wrapper, input } = mountInput({ precision: 3 })
    await typeInto(input, '0.015')
    expect(lastState(wrapper).code).toBe('step')
  })

  it('IME 组词期间不解析, 组词结束才校验', async () => {
    const { wrapper, input } = mountInput()
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.value = '1.2'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await Promise.resolve()
    // 组词中 state 不变化(仍是 empty)
    expect(lastState(wrapper).code).toBe('empty')

    input.dispatchEvent(new CompositionEvent('compositionend'))
    await wrapper.vm.$nextTick()
    expect(lastState(wrapper).code).toBe('ok')
  })

  it('表单 reset 恢复初始值、草稿与提示', async () => {
    const form = document.createElement('form')
    document.body.appendChild(form)
    const wrapper = mount(DecimalInput, {
      props: { modelValue: '12.34', name: 'r1', precision: 2, min: null, max: null, step: null },
      attachTo: form,
    })
    await wrapper.vm.$nextTick()
    const input = wrapper.get('input').element as HTMLInputElement
    expect(input.value).toBe('12.34')

    input.focus()
    input.value = '99.99'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(input.value).toBe('99.99')

    form.dispatchEvent(new Event('reset', { bubbles: true }))
    await wrapper.vm.$nextTick()
    expect(input.value).toBe('12.34')
    const updates = wrapper.emitted('update:modelValue')
    expect(updates?.[updates.length - 1]).toEqual(['12.34'])
    expect(lastState(wrapper).code).toBe('ok')

    wrapper.unmount()
    form.remove()
  })

  it('负零: 保留负号, 校验按零通过, 提交值保留 -0', async () => {
    const { wrapper, input } = mountInput({ modelValue: null })
    await typeInto(input, '-0')
    expect(lastState(wrapper).code).toBe('ok')
    const updates = wrapper.emitted('update:modelValue')
    expect(updates?.[updates.length - 1]).toEqual(['-0'])

    input.dispatchEvent(new FocusEvent('blur'))
    await wrapper.vm.$nextTick()
    expect(input.value).toBe('-0')
  })

  it('两字段实例状态互不影响', async () => {
    const w1 = mount(DecimalInput, {
      props: { modelValue: '1', name: 'a', precision: 2, min: null, max: null, step: null },
      attachTo: document.body,
    })
    const w2 = mount(DecimalInput, {
      props: { modelValue: '2', name: 'b', precision: 2, min: null, max: null, step: null },
      attachTo: document.body,
    })
    const i1 = w1.get('input').element as HTMLInputElement
    i1.focus()
    i1.value = '1.5'
    i1.dispatchEvent(new Event('input', { bubbles: true }))
    await w1.vm.$nextTick()

    expect((w2.get('input').element as HTMLInputElement).value).toBe('2')
    expect(lastState(w1).code).toBe('ok')
    w1.unmount()
    w2.unmount()
  })
})
