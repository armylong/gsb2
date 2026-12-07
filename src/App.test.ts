// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import App from './App.vue'
import { EXERCISES } from './chem/exercises'
import { useStore } from './store/useStore'

type Store = ReturnType<typeof useStore>

function mountApp(): { wrapper: ReturnType<typeof mount>; store: Store } {
  const wrapper = mount(App, { attachTo: document.body })
  const store = useStore()
  return { wrapper, store }
}

async function flush() {
  await nextTick()
  await nextTick()
}

function findButton(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((b) => b.text().includes(text))
}

describe('App 集成冒烟', () => {
  let store: Store

  beforeEach(() => {
    localStorage.clear()
    store = useStore()
    store.loadExercise(EXERCISES[0].id)
  })

  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('初始挂载：元素表列出 H、O，未填系数显示问号', () => {
    const { wrapper } = mountApp()
    const symbols = wrapper.findAll('.el-symbol').map((r) => r.text())
    expect(symbols).toContain('H')
    expect(symbols).toContain('O')
    expect(wrapper.findAll('.missing').length).toBeGreaterThan(0)
  })

  it('填成 (2,1,2) 后显示已配平，计数表两边相等', async () => {
    const { wrapper } = mountApp()
    const [h2, o2] = store.state.equation.left
    const [h2o] = store.state.equation.right
    store.setCoefficient(h2.id, 2)
    store.setCoefficient(o2.id, 1)
    store.setCoefficient(h2o.id, 2)
    await flush()

    expect(wrapper.find('.tag-ok').exists()).toBe(true)
    expect(wrapper.text()).toContain('已配平')
    const hRow = wrapper.findAll('.tally-row').find((r) => r.text().startsWith('H'))!
    expect(hRow.findAll('.count').map((c) => c.text())).toEqual(['4', '4'])
  })

  it('点元素行高亮参与项；撤销后保留当前查看的元素', async () => {
    const { wrapper } = mountApp()
    const hRow = wrapper.findAll('.tally-row').find((r) => r.text().startsWith('H'))!
    await hRow.trigger('click')
    await flush()
    // H 只出现在 H2 与 H2O 两项
    expect(wrapper.findAll('.term-card.highlight')).toHaveLength(2)

    // 改动一个系数产生历史，再撤销；元素选择不应被清空
    const [h2] = store.state.equation.left
    store.setCoefficient(h2.id, 3)
    await flush()
    store.undo()
    await flush()
    expect(store.state.selectedElement).toBe('H')
    expect(wrapper.findAll('.term-card.highlight')).toHaveLength(2)
    expect(wrapper.find('.tally-row.selected').exists()).toBe(true)
  })

  it('成比例放大时提示可约分，并能对照两份式子后应用约分', async () => {
    const { wrapper } = mountApp()
    const [h2, o2] = store.state.equation.left
    const [h2o] = store.state.equation.right
    store.setCoefficient(h2.id, 4)
    store.setCoefficient(o2.id, 2)
    store.setCoefficient(h2o.id, 4)
    await flush()
    expect(wrapper.text()).toContain('可约分')

    await findButton(wrapper, '对照约分前后')!.trigger('click')
    await flush()
    expect(wrapper.find('.compare-dialog').exists()).toBe(true)
    expect(wrapper.text()).toContain('公因数 2')

    await findButton(wrapper, '应用约分后的系数')!.trigger('click')
    await flush()
    const coefs = [
      ...store.state.equation.left,
      ...store.state.equation.right,
    ].map((t) => t.coefficient)
    expect(coefs).toEqual([2, 1, 2])
  })

  it('多解题能展示两组互不成倍数的解', async () => {
    const { wrapper } = mountApp()
    store.loadExercise('multi-carbon')
    await flush()
    await findButton(wrapper, '寻找两组独立解')!.trigger('click')
    await flush()
    const groups = wrapper.findAll('.tag-ok').filter((t) => t.text().includes('第'))
    expect(groups).toHaveLength(2)
  })

  it('冲突锁定能定位到具体锁定项', async () => {
    const { wrapper } = mountApp()
    const [h2, o2] = store.state.equation.left
    const [h2o] = store.state.equation.right
    // H2=1、O2=1、H2O=2 在守恒方程上互相矛盾
    store.setCoefficient(h2.id, 1)
    store.toggleLock(h2.id)
    store.setCoefficient(o2.id, 1)
    store.toggleLock(o2.id)
    store.setCoefficient(h2o.id, 2)
    store.toggleLock(h2o.id)
    await flush()

    await findButton(wrapper, '检查锁定是否有解')!.trigger('click')
    await flush()
    expect(wrapper.text()).toContain('当前锁定条件无解')
    expect(wrapper.text()).toContain('造成冲突的锁定项')
    expect(wrapper.findAll('.conflict-list li').length).toBeGreaterThan(0)
  })

  it('分子式写到一半时指出不完整位置，且仍统计已解析部分', async () => {
    const { wrapper } = mountApp()
    store.addTerm('left')
    await flush()
    const newTerm = store.state.equation.left.at(-1)!
    store.setFormula(newTerm.id, 'Ca(OH')
    await flush()
    expect(wrapper.text()).toContain('不完整')
    expect(wrapper.text()).toContain('右括号')
    const symbols = wrapper.findAll('.el-symbol').map((r) => r.text())
    expect(symbols).toContain('Ca')
  })

  it('切换到带锁定提示的题目后，锁按钮立即反映锁定态', async () => {
    const { wrapper } = mountApp()
    store.loadExercise('kmno4')
    await flush()
    const lockButtons = wrapper
      .findAll('button')
      .filter((b) => b.text().includes('锁'))
      .map((b) => b.text())
    expect(lockButtons).toContain('🔒 已锁')
  })

  it('改动后自动写入 localStorage', async () => {
    vi.useFakeTimers()
    mountApp()
    const [h2] = store.state.equation.left
    store.setCoefficient(h2.id, 2)
    await vi.advanceTimersByTimeAsync(500)
    const raw = localStorage.getItem('chem-balance-autosave-v1')
    expect(raw).toBeTruthy()
    const data = JSON.parse(raw!)
    expect(data.kind).toBe('chem-session')
    expect(data.equation.left[0].coefficient).toBe(2)
  })
})
