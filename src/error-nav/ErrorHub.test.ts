import { describe, expect, it, beforeEach } from 'vitest'
import { createErrorHub } from './ErrorHub'
import type { Issue } from './types'

function issue(id: string, fieldKey: string, extra: Partial<Issue> = {}): Issue {
  return { id, fieldKey, ruleId: 'r', message: id, ...extra }
}

describe('ErrorHub 稳定锚点导航', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('按 data-field-key 聚焦默认控件，并按 步骤导航 → reveal → 聚焦 顺序执行', async () => {
    document.body.innerHTML = `
      <form id="f">
        <input data-field-key="caption:cap_1:text" id="cap-input" />
      </form>`
    const hub = createErrorHub()
    hub.attachRoot(document.getElementById('f'))
    const calls: string[] = []
    hub.setStepNavigator(async (i) => {
      calls.push(`step:${i.step}`)
      await Promise.resolve()
    })
    hub.registerAnchor({
      key: 'caption:cap_1:text',
      step: 2,
      reveal: async () => {
        calls.push('reveal')
        await Promise.resolve()
      },
    })
    hub.publish([issue('i1', 'caption:cap_1:text', { step: 2 })])

    const result = await hub.locate('i1')

    expect(result.ok).toBe(true)
    expect(document.activeElement?.id).toBe('cap-input')
    expect(calls).toEqual(['step:2', 'reveal'])
  })

  it('key 含冒号也能通过属性选择器找到控件', async () => {
    document.body.innerHTML = `<input data-field-key="wizard.caption.cap_demo_b.text" id="b" />`
    const hub = createErrorHub()
    hub.attachRoot(document.body)
    hub.publish([issue('x', 'wizard.caption.cap_demo_b.text')])
    const res = await hub.locate('x')
    expect(res.ok).toBe(true)
    expect(document.activeElement?.id).toBe('b')
  })

  it('图注交换顺序后，同一 fieldKey 仍定位到同一个 uid 对应的控件', async () => {
    document.body.innerHTML = `
      <ul>
        <li><input data-field-key="caption:cap_b:text" id="b" /></li>
        <li><input data-field-key="caption:cap_c:text" id="c" /></li>
      </ul>`
    const hub = createErrorHub()
    hub.attachRoot(document.body)

    // 初始顺序：b 是图注 2，c 是图注 3
    hub.publish([
      issue('cap_b:required', 'caption:cap_b:text', { message: '图注 2 为空', order: 110 }),
      issue('cap_c:proof', 'caption:cap_c:text', { message: '图注 3 待定', order: 121 }),
    ])
    await hub.locate('cap_c:proof')
    expect(document.activeElement?.id).toBe('c')

    // 交换顺序（DOM 中把两个 li 换位置；key 不变）
    const ul = document.querySelector('ul')!
    ul.prepend(ul.children[1]) // 现在 c 在前、b 在后
    hub.publish([
      issue('cap_c:proof', 'caption:cap_c:text', { message: '图注 2 待定（新序号）', order: 111 }),
      issue('cap_b:required', 'caption:cap_b:text', { message: '图注 3 为空（新序号）', order: 120 }),
    ])

    // 摘要里 c 的条目 id 不变；点击它仍聚焦 c 输入框（眼下排在第 2 位）
    await hub.locate('cap_c:proof')
    expect(document.activeElement?.id).toBe('c')
    expect(hub.issues.value[0].message).toContain('图注 2')
  })

  it('删除一条图注后其问题消失，其余条目仍可定位', async () => {
    document.body.innerHTML = `
      <input data-field-key="caption:cap_c:text" id="c" />`
    const hub = createErrorHub()
    hub.attachRoot(document.body)
    hub.publish([
      issue('cap_b:required', 'caption:cap_b:text'),
      issue('cap_c:proof', 'caption:cap_c:text'),
    ])
    hub.unregisterAnchor('caption:cap_b:text')
    hub.publish([issue('cap_c:proof', 'caption:cap_c:text')])

    expect(hub.issues.value).toHaveLength(1)
    const res = await hub.locate('cap_c:proof')
    expect(res.ok).toBe(true)
    expect(document.activeElement?.id).toBe('c')
    const missing = await hub.locate('cap_b:required')
    expect(missing.ok).toBe(false)
    expect(missing.reason).toBe('not-found')
  })

  it('修好当前项后点字段旁「下一项」不会跳过后继', async () => {
    document.body.innerHTML = `
      <form>
        <input data-field-key="a" id="a" />
        <input data-field-key="b" id="b" />
        <input data-field-key="c" id="c" />
      </form>`
    const hub = createErrorHub()
    hub.attachRoot(document.querySelector('form'))
    const A = issue('a:r', 'a', { order: 1 })
    const B = issue('b:r', 'b', { order: 2 })
    const C = issue('c:r', 'c', { order: 3 })
    hub.publish([A, B, C])

    await hub.locate(A)
    expect(document.activeElement?.id).toBe('a')

    // 用户修好 a → 控制器发布去掉 A 的列表
    hub.publish([B, C])

    // a 字段旁的「修好了，去下一项」应落到 B，而不是 C
    const next = await hub.goNextForField('a')
    expect(next.ok).toBe(true)
    expect(document.activeElement?.id).toBe('b')
  })

  it('修好倒数第二项后，字段旁「下一项」仍能跳到最后一项（边界不丢链）', async () => {
    document.body.innerHTML = `
      <form>
        <input data-field-key="a" id="a" />
        <input data-field-key="b" id="b" />
      </form>`
    const hub = createErrorHub()
    hub.attachRoot(document.querySelector('form'))
    const A = issue('a:r', 'a', { order: 1 })
    const B = issue('b:r', 'b', { order: 2 })
    hub.publish([A, B])

    await hub.locate(A)
    expect(hub.canAdvanceActiveField.value).toBe(true)

    // A 被修好，列表只剩最后一项 B
    hub.publish([B])
    expect(hub.activeFieldKey.value).toBe('a')
    expect(hub.canAdvanceActiveField.value).toBe(true)

    const next = await hub.goNextForField('a')
    expect(next.ok).toBe(true)
    expect(document.activeElement?.id).toBe('b')
    // 已在最后一项：没有再下一项
    expect(hub.canAdvanceActiveField.value).toBe(false)
  })

  it('没有问题时上下项安全返回失败', async () => {
    const hub = createErrorHub()
    hub.publish([])
    expect(await hub.goRelative(1)).toMatchObject({ ok: false })
    expect(await hub.goRelative(-1)).toMatchObject({ ok: false })
  })
})
