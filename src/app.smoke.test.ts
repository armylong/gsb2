// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp, nextTick } from 'vue'
import App from './App.vue'
import { store } from './store/review'

async function click(el: Element | null | undefined) {
  if (!el) throw new Error('click target not found')
  ;(el as HTMLElement).click()
  await nextTick()
  await Promise.resolve()
}

function byText(selector: string, text: string): Element | undefined {
  return Array.from(document.querySelectorAll(selector)).find((el) =>
    el.textContent?.includes(text),
  )
}

describe('App 端到端冒烟（jsdom）', () => {
  let container: HTMLElement
  let app: ReturnType<typeof createApp>

  beforeEach(() => {
    document.body.innerHTML = '<div id="smoke-root"></div>'
    container = document.getElementById('smoke-root')!
    app = createApp(App)
    app.mount(container)
  })

  afterEach(() => {
    app.unmount()
    document.body.innerHTML = ''
  })

  it('首屏渲染两场数据与五条泳道，原始信号按接收顺序出现', () => {
    expect(document.body.textContent).toContain('计时信号复核台')
    expect(document.body.textContent).toContain('演习场 A')
    expect(document.querySelectorAll('[id^="lane-card-R1-"]')).toHaveLength(5)
    // 原始面板行按 seq 顺序：RAW-A-001 在 RAW-A-018 之前
    const ids = Array.from(document.querySelectorAll('.raw-row .raw-id')).map((e) => e.textContent)
    expect(ids.indexOf('RAW-A-001')).toBeLessThan(ids.indexOf('RAW-A-018'))
    expect(document.body.textContent).toContain('迟到包')
    expect(document.body.textContent).toContain('疑似重复')
  })

  it('2道选择重复簇内另一条 -> 预览提示下游不变 -> 采用 -> 卡片更新 -> 撤回恢复', async () => {
    const card2 = document.getElementById('lane-card-R1-2')!
    const nodes = card2.querySelectorAll('.tnode')
    await click(nodes[1]) // 折返节点
    const drawer = document.querySelector('.drawer')
    expect(drawer).not.toBeNull()
    expect(drawer?.textContent).toContain('下游影响')

    const cand9 = byText('.drawer .cand-row', 'RAW-A-009')
    await click(cand9)
    expect(document.querySelector('.cascade-banner')?.textContent).toContain('后面的趟次对位不变')

    await click(document.querySelector('.drawer .overlay-foot .btn-primary'))
    expect(document.querySelector('.drawer')).toBeNull()
    const chips = card2.querySelectorAll('.node-signal')
    expect(chips[1].textContent).toContain('RAW-A-009')

    const undoBtn = Array.from(card2.querySelectorAll('.lane-actions .btn')).find((b) =>
      b.textContent?.includes('撤回'),
    )
    await click(undoBtn)
    const chips2 = card2.querySelectorAll('.node-signal')
    expect(chips2[1].textContent).toContain('RAW-A-008')
  })

  it('3道选择晚折返候选时级联预览显示终点改号并可采用', async () => {
    const card3 = document.getElementById('lane-card-R1-3')!
    await click(card3.querySelectorAll('.tnode')[1])
    await click(byText('.drawer .cand-row', 'RAW-A-010'))
    const banner = document.querySelector('.cascade-banner')
    expect(banner?.classList.contains('on')).toBe(true)
    expect(banner?.textContent).toContain('后续趟次的对位')
    const diffs = Array.from(document.querySelectorAll('.drawer .diff-row')).map((d) => d.textContent ?? '')
    expect(diffs.find((d) => d.includes('终点'))).toContain('RAW-A-012')
    expect(diffs.find((d) => d.includes('终点'))).toContain('RAW-A-016')
    await click(document.querySelector('.drawer .overlay-foot .btn-primary'))
    expect(card3.querySelectorAll('.node-signal')[2].textContent).toContain('RAW-A-016')
  })

  it('切到 B 场：1道缺终点，补登手记时间后卡片出现 ADD 记录', async () => {
    await click(byText('.race-tab', '演习场 B'))
    expect(document.querySelectorAll('[id^="lane-card-R2-"]')).toHaveLength(4)
    const card1 = document.getElementById('lane-card-R2-1')!
    expect(card1.textContent).toContain('缺终点')

    const finishNode = card1.querySelectorAll('.tnode')[2]
    expect(finishNode.classList.contains('state-missing')).toBe(true)
    await click(finishNode)
    await click(byText('.drawer .overlay-foot .btn', '补登一次'))

    const modal = document.querySelector('.modal')
    expect(modal?.textContent).toContain('补登一次触板信号')
    const timeInput = document.querySelector<HTMLInputElement>('.modal input.form-input')!
    expect(timeInput.value).toBe('58.76')
    expect(document.querySelector('.modal .form-error')).toBeNull()

    await click(document.querySelector('.modal .overlay-foot .btn-primary'))
    expect(document.querySelector('.modal')).toBeNull()
    const finishChip = card1.querySelectorAll('.node-signal')[2]
    expect(finishChip.textContent).toContain('ADD-R2-')
    expect(card1.textContent).toContain('58.760')
  })

  it('R1 改派 RAW-A-007 到5道：预览两道分段后确认，4道已确认成绩回到待复核', async () => {
    await click(byText('.race-tab', '演习场 A'))
    const row = byText('.raw-row', 'RAW-A-007')!
    const reassignBtn = Array.from(row.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('改派'),
    )
    await click(reassignBtn)
    expect(document.querySelector('.modal')).not.toBeNull()

    await click(Array.from(document.querySelectorAll('.target-lane-btn')).find((b) => b.textContent?.trim() === '5'))
    await nextTick()
    const modal = document.querySelector('.modal')!
    expect(modal.textContent).toContain('RAW-A-011')
    expect(modal.textContent).toContain('移出后')
    expect(modal.textContent).toContain('移入后')
    // 4道预置已确认 -> 警告会回到待复核
    expect(modal.textContent).toContain('已确认完赛的泳道')

    await click(document.querySelector('.modal .overlay-foot .btn-primary'))
    expect(document.querySelector('.modal')).toBeNull()
    const card4 = document.getElementById('lane-card-R1-4')!
    expect(card4.querySelector('.status-pill')?.textContent).toContain('待复核')
    expect(card4.querySelectorAll('.node-signal')[1].textContent).toContain('RAW-A-011')
    // 1道未受影响仍有效
    expect(document.getElementById('lane-card-R1-1')?.querySelector('.status-pill')?.textContent).toContain('成绩有效')

    // 侧栏操作记录出现跨泳道事务
    await click(byText('.side-tab', '操作记录'))
    expect(document.body.textContent).toContain('改派 RAW-A-007：4道 → 5道')
  })

  it('非法补登时间被拦截且对话框不关闭', async () => {
    store.setRace('R2')
    store.openAdd('R2', 1, 'finish')
    await nextTick()
    const input = document.querySelector<HTMLInputElement>('.modal input.form-input')!
    input.value = '-0.2'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(document.querySelector('.modal .form-error')?.textContent).toContain('早于出发')
    const submit = document.querySelector<HTMLButtonElement>('.modal .overlay-foot .btn-primary')!
    expect(submit.disabled).toBe(true)
    expect(document.querySelector('.modal')).not.toBeNull()
    store.closeAdd()
  })
})
