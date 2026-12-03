import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuditionManager } from './manager'
import { FakeAudioLoader } from './loader'
import { FakeSynth } from './synth'
import { DRILL_IDS, clipDuration, getClipDef } from './library'

/**
 * 用假定时器 + 假合成器驱动管理器：
 * - FakeSynth 只记录触发了哪些 token，不发声；
 * - performance.now 由我们的步进时钟提供，保证 40ms tick 的 dt 确定；
 * - 每次 advance 拆成 20ms 小步并冲刷微任务，让加载 Promise 链完整跑完。
 */
let perfNow = 0

function setup() {
  const synth = new FakeSynth()
  const loader = new FakeAudioLoader()
  const manager = new AuditionManager(synth, loader)
  return { manager, synth, loader }
}

async function advance(ms: number, step = 20): Promise<void> {
  let remaining = ms
  while (remaining > 0) {
    const chunk = Math.min(step, remaining)
    perfNow += chunk
    await vi.advanceTimersByTimeAsync(chunk)
    remaining -= chunk
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  perfNow = 0
  vi.spyOn(performance, 'now').mockImplementation(() => perfNow)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('竞态：连点三条，晚到的慢准备不发声', () => {
  it('只有最后选中的快条目播放，两条慢样音晚到后仅变为 ready', async () => {
    const { manager, synth } = setup()

    void manager.play('word-morning') // 1800ms 慢 A
    await advance(10)
    void manager.play('word-library') // 3200ms 慢 B
    await advance(10)
    void manager.play('word-delicious') // 420ms 快 C

    await advance(1400) // 快 C 准备 + 播完（约 0.64s）
    expect(manager.runtime('word-delicious').status).toBe('ended')
    expect(synth.playedTexts()).toEqual(['美', '味'])

    await advance(2600) // A、B 的假加载先后晚到

    // 关键不变量：旧条目晚到没有任何声音
    expect(synth.playedTexts()).toEqual(['美', '味'])
    expect(synth.playedTexts()).not.toContain('早')
    expect(synth.playedTexts()).not.toContain('图')

    // 旧条目停在「已就绪」，按钮应显示播放而不是暂停
    expect(manager.runtime('word-morning').status).toBe('ready')
    expect(manager.runtime('word-library').status).toBe('ready')
    expect(manager.state.activeId).toBe('word-delicious')

    // 晚到后再点旧条目，可以正常播放（缓存已就绪）
    void manager.play('word-morning')
    await advance(1600)
    expect(manager.runtime('word-morning').status).toBe('ended')
    expect(synth.playedTexts()).toContain('早')
    expect(synth.playedTexts()).toContain('晨')
  })
})

describe('失败样音：报错、可重试、可改听', () => {
  it('恒失败样音进入 error 且不发声；重试仍失败；改听其他条目正常', async () => {
    const { manager, synth } = setup()

    void manager.play('word-broken') // 800ms 后拒绝
    await advance(1200)

    const broken = manager.runtime('word-broken')
    expect(broken.status).toBe('error')
    expect(broken.error).toContain('损坏')
    expect(synth.played).toHaveLength(0)

    // 点按钮 = 重试（primaryAction 在 error 时走 play）
    manager.primaryAction('word-broken')
    await advance(1200)
    expect(manager.runtime('word-broken').status).toBe('error')
    expect(manager.runtime('word-broken').attempts).toBe(2)
    expect(synth.played).toHaveLength(0)

    // 照常试别条
    void manager.play('word-apple')
    await advance(1400)
    expect(manager.runtime('word-apple').status).toBe('ended')
    expect(synth.playedTexts()).toEqual(['苹', '果'])
  })
})

describe('顺序队列：第二段失败后自动续听第三段，且可单独重试第二段', () => {
  it('演练三段按序播放，drill-2 首次失败被跳过，drill-3 照常播放；重试 drill-2 成功', async () => {
    const { manager, synth } = setup()

    void manager.playQueue(DRILL_IDS, '本地演练')

    // 完整走一遍：1(320+~3.4s) → 2(750 失败 + 850 等待) → 3(320+~3.4s)
    await advance(11000)

    const q = manager.state.queue
    expect(q).not.toBeNull()
    expect(q?.finished).toBe(true)
    expect(q?.index).toBe(2)

    expect(manager.runtime('drill-1').status).toBe('ended')
    expect(manager.runtime('drill-2').status).toBe('error')
    expect(manager.runtime('drill-3').status).toBe('ended')

    // 发声顺序恰好是第 1 段全部 token + 第 3 段全部 token，第 2 段一个音都没有
    expect(synth.playedTexts()).toEqual([
      '上课铃响了，', '同学们', '安静地', '走进', '教室。',
      '下课以后，', '我和同学', '一起', '去操场', '打球。'
    ])
    expect(synth.playedTexts()).not.toContain('老师请我')

    // 单独重试失败的第二段：第二次尝试不再失败
    manager.primaryAction('drill-2')
    await advance(4600)
    expect(manager.runtime('drill-2').status).toBe('ended')
    expect(synth.playedTexts()).toContain('老师请我')
    expect(synth.playedTexts()).toContain('课文。')
  })

  it('队列失败后的自动跳转定时器在关闭课程时被取消，不会播第三段', async () => {
    const { manager, synth, loader } = setup()

    void manager.playQueue(DRILL_IDS, '本地演练')
    // 走到第 2 段失败、自动跳转倒计时（850ms）尚未触发
    await advance(4700)
    expect(manager.runtime('drill-2').status).toBe('error')

    manager.closeCourse()
    expect(manager.state.closed).toBe(true)
    expect(loader.pendingCount).toBe(0) // 所有假加载定时器已清

    await advance(6000)
    // 第 3 段绝不能因为晚到的队列定时器而响起
    expect(synth.playedTexts()).not.toContain('下课以后，')
    expect(manager.runtime('drill-3').status).toBe('idle')
  })
})

describe('暂停 / 拖动 / 边界：标亮与实际位置一致', () => {
  it('暂停保留位置；seek 后 tokenIndex 与时间轴一致；拖到终点再播放走结束逻辑', async () => {
    const { manager, synth } = setup()
    const id = 'seg-m2'
    const def = getClipDef(id)
    const total = clipDuration(def)

    void manager.play(id)
    await advance(1600) // 950 准备 + 约 650ms 播放
    manager.pause()
    const pausedPos = manager.runtime(id).position
    expect(manager.runtime(id).status).toBe('paused')
    expect(pausedPos).toBeGreaterThan(0.4)
    expect(synth.stoppedCount).toBeGreaterThan(0)

    // 拖到 2.0s：高亮必须等于最后一个 start <= 2.0 的 token
    manager.seek(id, 2.0)
    const rt = manager.runtime(id)
    const expectedIndex = def.tokens.reduce((acc, t, i) => (t.start <= 2.0 + 1e-6 ? i : acc), 0)
    expect(rt.position).toBeCloseTo(2.0, 3)
    expect(rt.tokenIndex).toBe(expectedIndex)
    expect(def.tokens[rt.tokenIndex].start).toBeLessThanOrEqual(2.0 + 1e-6)

    // 恢复后位置继续前进
    manager.resume()
    expect(rt.status).toBe('playing')
    const before = rt.position
    await advance(400)
    expect(rt.position).toBeGreaterThan(before)

    // 暂停后拖到段尾边界：标亮落在最后一个词句
    manager.pause()
    manager.seek(id, total)
    expect(rt.position).toBeCloseTo(total, 3)
    expect(rt.tokenIndex).toBe(def.tokens.length - 1)

    // 在边界按继续 → 单条（无队列）进入 ended，而不是从头重播
    manager.resume()
    expect(rt.status).toBe('ended')
  })

  it('播放中拖动进度会截断当前音并从新位置继续触发后续 token', async () => {
    const { manager, synth } = setup()
    const id = 'seg-m1'
    const def = getClipDef(id)
    const total = clipDuration(def)

    void manager.play(id)
    await advance(1200) // 480 准备 + 播放中
    expect(manager.runtime(id).status).toBe('playing')

    manager.seek(id, total - 0.2)
    expect(synth.stoppedCount).toBeGreaterThan(0)
    await advance(800)
    expect(manager.runtime(id).status).toBe('ended')
  })
})

describe('关闭与重开', () => {
  it('closeCourse 后在途慢加载晚到不发声；reopen 后可正常播放', async () => {
    const { manager, synth, loader } = setup()

    void manager.play('word-library') // 3200 慢
    await advance(200)
    manager.closeCourse()
    expect(manager.state.closed).toBe(true)
    expect(loader.pendingCount).toBe(0)

    await advance(5000)
    expect(synth.played).toHaveLength(0)

    manager.reopenCourse()
    expect(manager.state.closed).toBe(false)
    expect(manager.state.activeId).toBeNull()

    void manager.play('word-apple')
    await advance(1400)
    expect(synth.playedTexts()).toEqual(['苹', '果'])
    expect(manager.runtime('word-apple').status).toBe('ended')
  })

  it('resetClips 清掉演练状态与队列', async () => {
    const { manager } = setup()
    void manager.playQueue(DRILL_IDS, '演练')
    await advance(1200)
    manager.resetClips(DRILL_IDS)
    expect(manager.state.queue).toBeNull()
    expect(manager.state.activeId).toBeNull()
    expect(manager.state.clips['drill-1']).toBeUndefined()
  })
})
