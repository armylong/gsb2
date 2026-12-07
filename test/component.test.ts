import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ScaleRuler from '../src/components/ScaleRuler.vue'
import { VOLTAGE_UNITS } from '../src/lib/units'
import type { RulerConfig, RulerState } from '../src/lib/types'

function makeConfig(overrides: Partial<RulerConfig> = {}): RulerConfig {
  return {
    kind: 'linear',
    min: 0,
    max: 100,
    unitId: 'mV',
    precision: 0,
    orientation: 'horizontal',
    reversed: false,
    accent: 'var(--series-1)',
    label: '测试',
    ...overrides,
  }
}

const state = (): RulerState => ({ marker: 0.025, range: { from: 0.01, to: 0.05 } })

describe('ScaleRuler component', () => {
  it('渲染尺面、刻度与标记手柄', () => {
    const wrapper = mount(ScaleRuler, {
      props: { config: makeConfig(), units: VOLTAGE_UNITS, modelValue: state() },
    })
    expect(wrapper.find('svg').exists()).toBe(true)
    expect(wrapper.findAll('line').length).toBeGreaterThan(3)
    const marker = wrapper.find('[role="slider"]')
    expect(marker.exists()).toBe(true)
    expect(marker.attributes('aria-valuemin')).toBe('0')
    expect(marker.attributes('aria-valuemax')).toBe('100')
  })

  it('方向键按观察精度移动标记并发出更新（基准单位）', async () => {
    const wrapper = mount(ScaleRuler, {
      props: { config: makeConfig({ precision: 1 }), units: VOLTAGE_UNITS, modelValue: state() },
    })
    await wrapper.find('[role="slider"]').trigger('keydown', { key: 'ArrowUp' })
    const emitted = wrapper.emitted('update:modelValue')!
    const next = emitted[0][0] as RulerState
    // 0.025 V = 25 mV，+0.1 mV 后 = 0.0251 V
    expect(next.marker).toBeCloseTo(0.0251, 10)
  })

  it('反向显示不改变方向键的数值语义', async () => {
    const wrapper = mount(ScaleRuler, {
      props: {
        config: makeConfig({ reversed: true }),
        units: VOLTAGE_UNITS,
        modelValue: state(),
      },
    })
    await wrapper.find('[role="slider"]').trigger('keydown', { key: 'ArrowRight' })
    const next = wrapper.emitted('update:modelValue')![0][0] as RulerState
    expect(next.marker).toBeGreaterThan(0.025)
  })

  it('对数尺上零读数显示越界提示而不是崩溃', () => {
    const wrapper = mount(ScaleRuler, {
      props: {
        config: makeConfig({ kind: 'log', min: 0.001, max: 100 }),
        units: VOLTAGE_UNITS,
        modelValue: { marker: 0, range: null },
      },
    })
    expect(wrapper.text()).toContain('无定义')
    expect(wrapper.find('[role="slider"]').exists()).toBe(false)
  })

  it('越界区间端点渲染真实读数的提示', () => {
    const wrapper = mount(ScaleRuler, {
      props: {
        config: makeConfig({ min: 0, max: 10 }),
        units: VOLTAGE_UNITS,
        modelValue: { marker: null, range: { from: -0.01, to: 0.005 } },
      },
    })
    // 起点 -10 mV 超出 [0,10] mV，仍要显示其真实值
    expect(wrapper.text()).toContain('-10')
    expect(wrapper.text()).toContain('超出本尺范围')
  })

  it('纵向模式渲染纵向布局类名', () => {
    const wrapper = mount(ScaleRuler, {
      props: {
        config: makeConfig({ orientation: 'vertical' }),
        units: VOLTAGE_UNITS,
        modelValue: state(),
      },
    })
    expect(wrapper.classes()).toContain('ruler--vertical')
  })

  it('点尺面空白处创建新区间', async () => {
    const wrapper = mount(ScaleRuler, {
      props: { config: makeConfig(), units: VOLTAGE_UNITS, modelValue: { marker: null, range: null } },
      attachTo: document.body,
    })
    const track = wrapper.find('.ruler__track')
    await track.trigger('pointerdown', { clientX: 40, clientY: 10 })
    const emitted = wrapper.emitted('update:modelValue')
    expect(emitted).toBeTruthy()
    const next = emitted![0][0] as RulerState
    expect(next.range).not.toBeNull()
    expect(next.range!.from).toBe(next.range!.to)
  })
})
