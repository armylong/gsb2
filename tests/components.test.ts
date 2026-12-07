import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import TableGrid from '../src/components/TableGrid.vue'
import App from '../src/App.vue'
import { groupedTable, plainTable } from '../src/domain/sample'

describe('表格渲染', () => {
  it('普通表是真的 HTML 表格，没有合并格', () => {
    const wrapper = mount(TableGrid, {
      props: { table: plainTable, annotationEnabled: true },
    })
    expect(wrapper.find('table').exists()).toBe(true)
    expect(wrapper.findAll('td.data-cell').length).toBe(plainTable.cells.length)
    expect(wrapper.findAll('[rowspan="3"]').length).toBe(0)
  })

  it('分组表的合并表头用 rowspan / colspan 表达', () => {
    const wrapper = mount(TableGrid, {
      props: { table: groupedTable, annotationEnabled: true },
    })
    const header = wrapper.find('[data-header-id="g-rh-east"]')
    expect(header.element.tagName).toBe('TH')
    expect(header.attributes('rowspan')).toBe('3')
    const month = wrapper.find('[data-header-id="g-ch-m2"]')
    expect(month.attributes('colspan')).toBe('2')
  })

  it('点格子会发出 select 事件', async () => {
    const wrapper = mount(TableGrid, {
      props: { table: groupedTable, selectedCellId: 'g-cell-0-0', annotationEnabled: true },
    })
    await wrapper.find('[data-cell-id="g-cell-1-2"]').trigger('click')
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['g-cell-1-2'])
  })

  it('方向键逐格移动并跳过合并覆盖的区域', async () => {
    const wrapper = mount(TableGrid, {
      attachTo: document.body,
      props: { table: groupedTable, selectedCellId: 'g-cell-0-0', annotationEnabled: true },
    })
    const first = wrapper.find('[data-cell-id="g-cell-0-0"]')
    ;(first.element as HTMLElement).focus()
    await first.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['g-cell-0-1'])

    const second = wrapper.find('[data-cell-id="g-cell-0-1"]')
    await second.trigger('keydown', { key: 'ArrowDown' })
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['g-cell-1-1'])

    // 第 4 行第 2/3 列被备注格覆盖，从左往右移动应落到备注格
    const noteLeft = wrapper.find('[data-cell-id="g-cell-4-1"]')
    await noteLeft.trigger('keydown', { key: 'ArrowRight' })
    expect(wrapper.emitted('select')?.at(-1)).toEqual(['g-cell-note'])
    wrapper.unmount()
  })

  it('当前格带无障碍读法', () => {
    const wrapper = mount(TableGrid, {
      props: { table: groupedTable, selectedCellId: 'g-cell-0-0', annotationEnabled: true },
    })
    const label = wrapper.find('[data-cell-id="g-cell-0-0"]').attributes('aria-label')
    expect(label).toContain('东校区 / 一班 × 1 月 / 场次')
    expect(wrapper.find('[data-cell-id="g-cell-0-0"]').attributes('aria-selected')).toBe('true')
  })

  it('无法解析的格有标记', () => {
    const wrapper = mount(TableGrid, {
      props: { table: groupedTable, annotationEnabled: true },
    })
    const broken = wrapper.find('[data-cell-id="g-cell-2-1"]')
    expect(broken.classes()).toContain('broken')
    const ok = wrapper.find('[data-cell-id="g-cell-0-0"]')
    expect(ok.classes()).not.toContain('broken')
  })
})

describe('应用交互', () => {
  it('选中格后检查器显示完整读法和来源', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    const cell = wrapper.find('[data-cell-id="g-cell-0-0"]')
    await cell.trigger('click')
    const reading = wrapper.find('[data-test-reading]').text()
    expect(reading).toContain('东校区 / 一班 × 1 月 / 场次')
    expect(wrapper.find('[data-source-header="g-rh-east"]').exists()).toBe(true)
    expect(wrapper.find('[data-source-header="g-ch-m1"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('切到普通表后表格重新渲染', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    await wrapper.find('[data-test="table-select"]').setValue('plain')
    await wrapper.find('[data-cell-id="p-cell-0-0"]').trigger('click')
    expect(wrapper.find('[data-cell-id="g-cell-0-0"]').exists()).toBe(false)
    expect(wrapper.find('[data-test-reading]').text()).toContain('东校区 / 一班 × 1 月 / 场次')
    wrapper.unmount()
  })

  it('检查器能把小计的显式引用移除，读法随之变化', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    await wrapper.find('[data-cell-id="g-cell-total"]').trigger('click')
    expect(wrapper.find('[data-test-reading]').text()).toContain('1 月 / 2 月 / 3 月')
    const removeButtons = wrapper.findAll('.ref-item .btn')
    await removeButtons[0].trigger('click')
    const reading = wrapper.find('[data-test-reading]').text()
    expect(reading).toContain('2 月 / 3 月')
    expect(reading).not.toContain('1 月')
    wrapper.unmount()
  })

  it('移动整组列后表格结构与检查器同步更新', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    await wrapper.find('[data-test="group-select"]').setValue('g-ch-m3')
    await wrapper.find('[data-test="anchor-select"]').setValue('g-ch-m1')
    await wrapper.find('[data-action="move"]').trigger('click')
    const order = wrapper.findAll('th.col-header').map((th) => th.text())
    expect(order.slice(0, 3)).toEqual(['3 月', '1 月', '2 月'])
    const status = wrapper.find('[data-test-status]').text()
    expect(status).toContain('移动列分组')
    wrapper.unmount()
  })

  it('合并 1 月与 2 月后，改动对照列出新增与丢失', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    const checkboxes = wrapper.findAll('.merge-check input')
    await checkboxes[0].setValue(true)
    await checkboxes[3].setValue(true)
    await wrapper.find('[data-test="merge-text"]').setValue('上半年')
    await wrapper.find('[data-action="merge"]').trigger('click')
    expect(wrapper.text()).toContain('上半年')
    expect(wrapper.findAll('[data-change="added"]').length).toBeGreaterThan(0)
    expect(wrapper.findAll('[data-change="lost"]').length).toBeGreaterThan(0)
    wrapper.unmount()
  })

  it('结构改动会提示原先有效的显式引用失效', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    const checkboxes = wrapper.findAll('.merge-check input')
    await checkboxes[0].setValue(true)
    await checkboxes[3].setValue(true)
    await wrapper.find('[data-test="merge-text"]').setValue('上半年')
    await wrapper.find('[data-action="merge"]').trigger('click')
    expect(wrapper.find('[data-test-last-change]').text()).toContain('显式引用失效')
    expect(wrapper.find('[data-test-last-change]').text()).toContain('2 月')
    wrapper.unmount()
  })

  it('拆回合并头恢复结构并可撤销', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    const checkboxes = wrapper.findAll('.merge-check input')
    await checkboxes[0].setValue(true)
    await checkboxes[3].setValue(true)
    await wrapper.find('[data-test="merge-text"]').setValue('上半年')
    await wrapper.find('[data-action="merge"]').trigger('click')
    await wrapper.find('[data-action="undo"]').trigger('click')
    expect(wrapper.text()).not.toContain('上半年')
    wrapper.unmount()
  })
})
