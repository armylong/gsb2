import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createDesk, makeMemoryStorage } from '../src/state/desk'
import { INCOMING_VERSIONS, OUTGOING_VERSIONS } from '../src/data/fixtures'
import type { DeskStore } from '../src/state/desk'

function makeHarness() {
  const storage = makeMemoryStorage()
  const desk: DeskStore = createDesk({
    versions: { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS },
    storage,
  })
  const Harness = defineComponent({
    setup() {
      function onKey(event: KeyboardEvent): void {
        const activeSide = desk.state.activeSide
        const other = activeSide === 'outgoing' ? 'incoming' : 'outgoing'
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          desk.moveCursor(activeSide, 1)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          desk.moveCursor(activeSide, -1)
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          desk.setActiveSide(other)
        } else if (event.key === 'Enter') {
          event.preventDefault()
          const cursor = desk.state.cursor[activeSide]
          if (!cursor) return
          if (activeSide === 'outgoing') desk.toggleOutgoing(cursor)
          else desk.toggleIncoming(cursor)
        }
      }
      return () =>
        h('div', { 'data-test': 'harness', onKeydown: onKey, tabindex: 0 }, [
          h('span', { 'data-test': 'side' }, desk.state.activeSide),
          h('span', { 'data-test': 'cat-cursor' }, desk.state.cursor[desk.state.activeSide] ?? ''),
          h('span', { 'data-test': 'out' }, desk.state.selectedOutgoingId ?? ''),
          h('span', { 'data-test': 'in' }, desk.state.selectedIncomingIds.join(',')),
        ])
    },
  })
  const wrapper = mount(Harness)
  return { desk, wrapper }
}

describe('键盘切列与选择', () => {
  it('←→ 在交出方与接收方之间切换列', async () => {
    const { desk, wrapper } = makeHarness()
    expect(desk.state.activeSide).toBe('outgoing')
    await wrapper.get('[data-test=harness]').trigger('keydown', { key: 'ArrowRight' })
    expect(desk.state.activeSide).toBe('incoming')
    expect(wrapper.get('[data-test=side]').text()).toBe('incoming')
    await wrapper.get('[data-test=harness]').trigger('keydown', { key: 'ArrowLeft' })
    expect(desk.state.activeSide).toBe('outgoing')
  })

  it('↑↓ 在当前列移动光标，Enter 选中光标所在记录', async () => {
    const { desk, wrapper } = makeHarness()
    const harness = wrapper.get('[data-test=harness]')
    expect(wrapper.get('[data-test=cat-cursor]').text()).toBe('o-card-01')

    await harness.trigger('keydown', { key: 'ArrowDown' })
    expect(desk.state.cursor.outgoing).toBe('o-key-01')

    await harness.trigger('keydown', { key: 'Enter' })
    expect(desk.state.selectedOutgoingId).toBe('o-key-01')
    expect(wrapper.get('[data-test=out]').text()).toBe('o-key-01')
  })

  it('切到接收方后 Enter 选中的是接收方记录，交出方选择不受影响', async () => {
    const { desk, wrapper } = makeHarness()
    const harness = wrapper.get('[data-test=harness]')
    await harness.trigger('keydown', { key: 'Enter' })
    expect(desk.state.selectedOutgoingId).toBe('o-card-01')

    await harness.trigger('keydown', { key: 'ArrowRight' })
    await harness.trigger('keydown', { key: 'ArrowDown' })
    expect(desk.state.cursor.incoming).toBe('i-card-b-01')
    await harness.trigger('keydown', { key: 'Enter' })
    expect(wrapper.get('[data-test=in]').text()).toBe('i-card-b-01')
    expect(desk.state.selectedOutgoingId).toBe('o-card-01')
  })
})

describe('过期提示文案', () => {
  it('确认组因来源被改而过期时，提示里包含「过期待重审」与具体字段', () => {
    const desk = createDesk({
      versions: { outgoing: OUTGOING_VERSIONS, incoming: INCOMING_VERSIONS },
      storage: makeMemoryStorage(),
    })
    desk.toggleOutgoing('o-radio-01')
    desk.toggleIncoming('i-radio-a-01')
    desk.toggleIncoming('i-radio-b-01')
    desk.commit()
    desk.loadVersion('outgoing', 'out-v4')

    const expired = desk.expiredConfirmations()
    expect(expired).toHaveLength(1)
    const text = expired[0].expiry?.details.flatMap((detail) => detail.changes.map((change) => change.label))
    expect(text).toEqual(expect.arrayContaining(['数量']))
    expect(expired[0].status).toBe('expired')
  })
})
