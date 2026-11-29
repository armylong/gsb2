import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import App from './App.vue'
import ChartGrid from './components/ChartGrid.vue'
import RowReader from './components/RowReader.vue'
import TrialPanel from './components/TrialPanel.vue'
import ProgressPanel from './components/ProgressPanel.vue'
import { useStore } from './composables/useStore'
import { STORE_KEY } from './injection'

describe('组件挂载冒烟', () => {
  it('整页能挂载并渲染出全部行与记号', () => {
    localStorage.clear()
    const wrapper = mount(App)
    // 往返样图 6 行
    expect(wrapper.findAll('.chart-row')).toHaveLength(6)
    // 格子、加针、并针都渲染了
    expect(wrapper.findAll('.cell').length).toBeGreaterThan(20)
    expect(wrapper.find('.kind-DEC').exists()).toBe(true)
    expect(wrapper.find('.kind-INC').exists()).toBe(true)
    // 行头显示行前/行后针数
    expect(wrapper.text()).toContain('行前 14')
  })

  it('点击格子驱动走行器, 当前格高亮', async () => {
    const wrapper = mount(App)
    const firstCell = wrapper.findAll('.cell')[2] // 跳过前两个边针
    await firstCell.trigger('click')
    expect(wrapper.find('.cell.is-walker').exists()).toBe(true)
  })

  it('切到练习稿能看到段级溢出标记', async () => {
    const wrapper = mount(App)
    // 通过顶部文档切换按钮操作, 保证用的是同一个 store
    const buttons = wrapper.findAll('.doc-select button')
    await buttons[2].trigger('click') // 练习稿
    expect(wrapper.find('.seg.overflow').exists()).toBe(true)
    expect(wrapper.text()).toContain('塞不下')
  })

  it('试改台改重复份数后采用, 出现分歧提示且可撤回', async () => {
    const wrapper = mount(App)
    // 点第一行的「试改此行」
    await wrapper.findAll('.chart-row')[0].find('button.ghost').trigger('click')
    expect(wrapper.text()).toContain('正在试改第 1 行')
    // 重复份数 +1
    const steppers = wrapper.findAll('.stepper button')
    await steppers[1].trigger('click') // 第二个是 +
    expect(wrapper.text()).toContain('开始针数和原稿不一样')
    // 采用
    const adoptBtn = wrapper.findAll('button').find((b) => b.text().includes('采用此修改'))
    expect(adoptBtn).toBeTruthy()
    await adoptBtn!.trigger('click')
    expect(wrapper.text()).toContain('已采用 1 处修改')
    // 撤回
    const undoBtn = wrapper.findAll('button').find((b) => b.text().includes('撤回上一次采用'))
    expect(undoBtn).toBeTruthy()
    await undoBtn!.trigger('click')
    expect(wrapper.text()).not.toContain('已采用 1 处修改')
  })

  it('各子组件单独挂载不报错', () => {
    const store = useStore()
    for (const C of [ChartGrid, RowReader, TrialPanel, ProgressPanel]) {
      const w = mount(C, { global: { provide: { [STORE_KEY as symbol]: store } } })
      expect(w.exists()).toBe(true)
    }
  })
})
