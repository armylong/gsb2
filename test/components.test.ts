import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ResultsPanel from '../src/components/ResultsPanel.vue'
import MergePanel from '../src/components/MergePanel.vue'
import App from '../src/App.vue'
import { createDesk, makeMemoryStorage } from '../src/state/desk'
import { INCOMING_VERSIONS, OUTGOING_VERSIONS } from '../src/data/fixtures'
import type { Confirmation } from '../src/domain/types'

function commitRadio(desk: ReturnType<typeof createDesk>): void {
  desk.toggleOutgoing('o-radio-01')
  desk.toggleIncoming('i-radio-a-01')
  desk.toggleIncoming('i-radio-b-01')
  expect(desk.commit().ok).toBe(true)
}

function buildDesk() {
  return createDesk({
    versions: { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS },
    storage: makeMemoryStorage(),
  })
}

describe('合并确认面板', () => {
  it('同名不同批次时逐条勾选，勾选前不可提交', async () => {
    const desk = buildDesk()
    desk.toggleOutgoing('o-card-01')
    desk.toggleIncoming('i-card-a-01')
    desk.toggleIncoming('i-card-b-01')

    const wrapper = mount(MergePanel, {
      props: {
        validation: desk.validation(),
        acknowledged: [],
        incomingRecords: desk.currentIncomingVersion().records,
        canCommit: desk.canCommit(),
        commitMessage: null,
      },
      attachTo: document.body,
    })

    expect(wrapper.get('[data-test=merge-status]').text()).toBe('待人工确认')
    expect(wrapper.get('[data-test=commit]').attributes('disabled')).toBeDefined()

    await wrapper.get('[data-test="ack-batch-mismatch-i-card-b-01"]').setValue(true)
    await wrapper.setProps({ acknowledged: ['batch-mismatch:i-card-b-01'], canCommit: true })
    expect(wrapper.get('[data-test=commit]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-test=coverage]').text()).toContain('与交出数量一致')
    wrapper.unmount()
  })
})

describe('结果区过期提示', () => {
  it('确认组因为来源被改而过期时，卡片显示「过期待重审」与具体字段', () => {
    const desk = buildDesk()
    commitRadio(desk)
    desk.loadVersion('outgoing', 'out-v4')

    const confirmation = desk.expiredConfirmations()[0] as Confirmation
    expect(confirmation.status).toBe('expired')

    const wrapper = mount(ResultsPanel, {
      props: {
        confirmations: desk.state.confirmations,
        traceRecordId: null,
        traceIds: [],
      },
      attachTo: document.body,
    })

    const card = wrapper.get('[data-status=expired]')
    expect(card.text()).toContain('过期待重审')
    expect(card.get('[data-test=expiry-line]').text()).toContain('过期待重审')
    expect(card.text()).toContain('数量')
    expect(card.text()).toContain('2 台 → 3 台')
    wrapper.unmount()
  })

  it('被删除的来源给出「已从当前清单删除」说明，且不提供就地重审', () => {
    const desk = buildDesk()
    commitRadio(desk)
    desk.loadVersion('incoming', 'in-v2')

    const wrapper = mount(ResultsPanel, {
      props: { confirmations: desk.state.confirmations, traceRecordId: null, traceIds: [] },
      attachTo: document.body,
    })
    const card = wrapper.get('[data-status=expired]')
    expect(card.text()).toContain('来源被删')
    expect(card.text()).toContain('已从当前清单删除')
    expect(card.find('button[data-test^=review-]').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('整页流程（含过期提示）', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })
  afterEach(() => {
    window.localStorage.clear()
  })

  it('确认后载入新版本，界面出现过期提示；刷新后提示与状态仍在', async () => {
    const wrapper = mount(App, { attachTo: document.body })
    const text = () => wrapper.text()

    await wrapper.get('[data-side=outgoing] [data-code="J-03"]').trigger('click')
    await wrapper.get('[data-side=incoming] [data-code="J-04"]').trigger('click')
    await wrapper.get('[data-side=incoming] [data-code="J-05"]').trigger('click')
    await wrapper.get('[data-test=commit]').trigger('click')
    expect(text()).toContain('1 有效组')

    await wrapper.get('[data-test=incoming-version]').setValue('in-v2')
    expect(text()).toContain('过期待重审')
    expect(text()).toContain('来源被删')

    wrapper.unmount()

    // 重新挂载相当于刷新页面：状态从 localStorage 带回来
    const revived = mount(App, { attachTo: document.body })
    expect(revived.find('[data-test=restore-banner]').exists()).toBe(true)
    expect(revived.text()).toContain('过期待重审')
    revived.unmount()
  })
})
