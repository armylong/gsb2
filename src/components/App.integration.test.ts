// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import App from '../App.vue'
import { useStore } from '../store/useStore'

const store = useStore()

function mountApp() {
  return mount(App, { global: { stubs: {} } })
}

function findButton(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((b) => b.text() === text)!
}

describe('绣线翻面练习 · 应用集成', () => {
  beforeEach(() => {
    store.loadPreset('running')
    store.setViewMode('both')
    store.setBoardMode('select')
    store.selectHole(null)
  })

  it('默认正反并排,渲染两块布板和 20 个编号孔', () => {
    const wrapper = mountApp()
    const svgs = wrapper.findAll('.cloth-svg')
    expect(svgs).toHaveLength(2)
    // 每块板 20 个可点击孔
    expect(wrapper.findAll('.hole-hit')).toHaveLength(40)
    expect(wrapper.text()).toContain('正面')
    expect(wrapper.text()).toContain('反面')
  })

  it('翻面后同一孔左右镜像:1 号孔在反面的 x 是正面的对侧', () => {
    const wrapper = mountApp()
    const svgs = wrapper.findAll('.cloth-svg')
    const frontX = Number(svgs[0].findAll('.hole-ring')[0].attributes('cx'))
    const backX = Number(svgs[1].findAll('.hole-ring')[0].attributes('cx'))
    expect(backX).toBeCloseTo(640 - frontX)
    const frontY = Number(svgs[0].findAll('.hole-ring')[0].attributes('cy'))
    const backY = Number(svgs[1].findAll('.hole-ring')[0].attributes('cy'))
    expect(backY).toBeCloseTo(frontY)
  })

  it('追加模式点孔会按正反面交替加针,针数从 13 变 14', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '在布板上追加针脚').trigger('click')
    expect(store.activeThread.value!.stitches).toHaveLength(13)
    // 点正面布板的 1 号孔(前 20 个 hit 属于正面板)
    await wrapper.findAll('.hole-hit')[0].trigger('click')
    const thread = store.activeThread.value!
    expect(thread.stitches).toHaveLength(14)
    // 上一针是 down(第13针),新针必须交替为 up
    expect(thread.stitches[13].dir).toBe('up')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.stitch-count').text()).toBe('14 针')
  })

  it('逐针回放时显示当前针序、孔号和从哪面到哪面', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '下一针 ›').trigger('click')
    expect(wrapper.text()).toMatch(/第\s*1\s*\/\s*13\s*针/)
    // 第一针 down:正面 → 反面,停在 1 号孔
    expect(wrapper.text()).toContain('1 号孔')
    expect(wrapper.text()).toContain('当前线头在反面')
    // 当前针的脉冲圈存在
    expect(wrapper.findAll('.current-ring').length).toBeGreaterThan(0)
  })

  it('练习二载入后有一处衔接冲突,并在布板和针序表标红', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '载入练习二').trigger('click')
    expect(wrapper.text()).toContain('1 处正反面衔接不上')
    expect(wrapper.findAll('.conflict-ring').length).toBeGreaterThan(0)
    expect(wrapper.findAll('.conflict-row')).toHaveLength(1)
    // 12 号孔的扎结也要画出来
    expect(wrapper.text()).toContain('结@12')
  })

  it('点 12 号孔能看到两根线共四次穿过,同孔多次逐行可读', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '载入练习二').trigger('click')
    // 正面板第 12 个孔(index=11)
    await wrapper.findAll('.hole-hit')[11].trigger('click')
    const panel = wrapper.find('.hole-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.find('h3').text()).toBe('12 号孔的全部穿过记录')
    expect(panel.findAll('.visit-item')).toHaveLength(4)
    expect(panel.text()).toContain('第 1 次被穿过')
    expect(panel.text()).toContain('第 4 次被穿过')
  })

  it('视图可切成单面,只渲染一块板', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '只看正面').trigger('click')
    expect(wrapper.findAll('.cloth-svg')).toHaveLength(1)
    await findButton(wrapper, '翻到反面').trigger('click')
    expect(wrapper.findAll('.cloth-svg')).toHaveLength(1)
  })

  it('编辑另一根线不会换掉正在查看的线', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '载入练习二').trigger('click')
    // 显式切到橙线查看
    const picks = wrapper.findAll('.thread-pick')
    expect(picks).toHaveLength(2)
    await picks[1].trigger('click')
    expect(store.activeThreadId.value).toBe('t-orange')
    // 在蓝线上做编辑(改向),当前查看对象不应被换掉
    const blue = store.project.threads.find((t) => t.id === 't-blue')!
    const target = blue.stitches[0].id
    store.toggleStitchDir('t-blue', target)
    expect(store.activeThreadId.value).toBe('t-orange')
    expect(blue.stitches[0].dir).toBe('up')
  })

  it('在冲突处补一针后冲突消失,正反面重新交替', async () => {
    const wrapper = mountApp()
    await findButton(wrapper, '载入练习二').trigger('click')
    const blue = store.project.threads.find((t) => t.id === 't-blue')!
    expect(blue.stitches[4].dir).toBe('down')
    expect(blue.stitches[5].dir).toBe('down')
    // 在第 5、6 针之间(边界 index=4)的 11 号孔补一针 up
    store.fixConflictByInsert('t-blue', 4, 11)
    const st = blue.stitches
    expect(st[5]).toMatchObject({ holeId: 11, dir: 'up', note: '补针修复' })
    expect(store.conflicts.value).toHaveLength(0)
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.conflict-row')).toHaveLength(0)
  })

  it('画面相交不产生扎结,只有显式扎结记录连接', () => {
    store.loadPreset('two')
    // 蓝线 7→3 与橙线在画面相交,但扎结只在 12 号孔有一处
    expect(store.project.knots).toHaveLength(1)
    expect(store.project.knots[0].holeId).toBe(12)
    expect([...store.project.knots[0].threadIds].sort()).toEqual(['t-blue', 't-orange'])
  })
})
