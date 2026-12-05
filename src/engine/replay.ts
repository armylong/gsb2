import type { Cue, Scenario } from '../types'
import { feed, ingestEvents } from '../store/console'
import { resolveCorrectCue } from '../store/navigation'

interface EngineHooks {
  onGateArmed?: (hint: string) => void
  onFinish?: () => void
}

/**
 * 脚本回放引擎：
 * - 以 90ms 心跳累积“虚拟时间”，按节拍 delay 依次执行；
 * - 暂停即停止累积，恢复时重置时间基准，不会跳拍；
 * - 速度倍率作用于虚拟时间累积（1x/2x/4x）；
 * - gate 节拍等待 UI 调用 releaseGate()（翻到中段或点演示按钮）。
 */
export class ReplayEngine {
  private timer: ReturnType<typeof setInterval> | null = null
  private idx = 0
  private accum = 0
  private lastTs = 0
  private gateReleased = false
  paused = false
  finished = false
  speed = 1

  constructor(
    public readonly scenario: Scenario,
    private readonly hooks: EngineHooks = {},
  ) {}

  start() {
    this.clearTimer()
    this.paused = false
    this.finished = false
    this.gateReleased = false
    this.idx = 0
    this.accum = 0
    feed.status = 'running'
    this.lastTs = performance.now()
    this.timer = setInterval(() => this.tick(), 90)
  }

  pause() {
    if (this.finished || this.paused) return
    this.paused = true
    feed.status = 'paused'
  }

  resume() {
    if (this.finished || !this.paused) return
    this.paused = false
    feed.status = 'running'
    this.lastTs = performance.now()
  }

  toggle() {
    if (this.finished) return
    if (this.paused) this.resume()
    else this.pause()
  }

  setSpeed(s: number) {
    this.speed = s
  }

  /** 释放中段闸门 */
  releaseGate() {
    this.gateReleased = true
    feed.gateFired = true
  }

  stop() {
    this.clearTimer()
  }

  private clearTimer() {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private tick() {
    if (this.paused || this.finished) return
    const now = performance.now()
    let dt = now - this.lastTs
    this.lastTs = now
    if (dt > 500) dt = 90 // 后台标签页节流后的保护
    this.accum += dt * this.speed

    let safety = 0
    while (this.idx < this.scenario.cues.length && safety < 24) {
      safety++
      const cue = this.scenario.cues[this.idx]

      if (cue.kind === 'gate' && !this.gateReleased) {
        if (!feed.gateArmed) {
          feed.gateArmed = true
          this.hooks.onGateArmed?.(cue.hint)
        }
        this.accum = 0
        return
      }

      if (this.accum < cue.delay) return
      this.accum -= cue.delay
      this.idx += 1
      feed.firedCues = this.idx
      this.runCue(cue)
    }

    if (this.idx >= this.scenario.cues.length && !this.finished) {
      this.finished = true
      feed.status = 'finished'
      this.clearTimer()
      this.hooks.onFinish?.()
    }
  }

  private runCue(cue: Cue) {
    if (cue.kind === 'deliver') {
      ingestEvents(cue.events)
      feed.deliverGroups += 1
    } else if (cue.kind === 'correct') {
      // 更正解析可能涉及展开与滚动补偿，异步完成即可，不阻塞后续节拍计时
      void resolveCorrectCue(cue.spec)
    }
  }
}
