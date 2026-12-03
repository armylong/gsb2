import type { SynthBackend, Token } from './types'

/**
 * 基于 Web Audio 的程序合成小样音：
 * 每个高亮词句对应一个带包络的三角波短音（带轻微音高滑动），
 * 不加载、不请求任何外部音频文件或麦克风。
 *
 * 发声时机由 AuditionManager 的虚拟时间轴在越过 token 起点时调用，
 * 所以声音与界面标亮同源、天然对齐。
 */
export class WebAudioSynth implements SynthBackend {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private voices = new Set<{ osc: OscillatorNode; gain: GainNode }>()

  /** 必须在用户手势的同步调用链里调用一次（点击按钮时 manager 会调用） */
  unlock(): void {
    if (typeof window === 'undefined') return
    if (!this.ctx) {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) return
      this.ctx = new Ctor()
      this.master = this.ctx.createGain()
      this.master.gain.value = 0.9
      this.master.connect(this.ctx.destination)
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => undefined)
    }
  }

  playToken(token: Token): void {
    if (!this.ctx || !this.master) return
    const ctx = this.ctx
    // 略微提前排队，抵消 setInterval 粒度带来的抖动
    const t0 = ctx.currentTime + 0.015
    const dur = Math.max(0.14, token.duration * 0.92)

    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(token.pitch, t0)
    osc.frequency.linearRampToValueAtTime(token.pitch * 1.05, t0 + dur)

    // 软起音 + 指数收束，避免爆音
    gain.gain.setValueAtTime(0.0001, t0)
    gain.gain.exponentialRampToValueAtTime(0.2, t0 + 0.025)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur)

    osc.connect(gain)
    gain.connect(this.master)
    osc.start(t0)
    osc.stop(t0 + dur + 0.05)

    const voice = { osc, gain }
    this.voices.add(voice)
    osc.onended = () => {
      this.voices.delete(voice)
      try {
        gain.disconnect()
      } catch {
        /* 已断开 */
      }
    }
  }

  /** 停掉所有正在响 / 已排队的音（暂停、切换、拖动、关闭时调用） */
  stopAll(): void {
    for (const voice of this.voices) {
      try {
        voice.osc.onended = null
        voice.osc.stop()
      } catch {
        /* 节点可能已停止 */
      }
      try {
        voice.gain.disconnect()
      } catch {
        /* noop */
      }
    }
    this.voices.clear()
  }

  /** 测试 / 卸载时关闭音频上下文 */
  dispose(): void {
    this.stopAll()
    if (this.ctx) {
      void this.ctx.close().catch(() => undefined)
      this.ctx = null
      this.master = null
    }
  }
}

/**
 * 测试用假合成器：只记录被触发的 token，不发出任何声音。
 * 用来断言「晚到的加载不会触发声音」「切换后旧条目不发声」等关键不变量。
 */
export class FakeSynth implements SynthBackend {
  readonly played: Array<{ id?: string; token: Token; at: number }> = []
  stoppedCount = 0
  unlockedCount = 0
  private clock = 0

  unlock(): void {
    this.unlockedCount++
  }

  /** 测试可推进虚拟时钟（仅用于记录顺序） */
  advanceClock(ms: number): void {
    this.clock += ms
  }

  playToken(token: Token): void {
    this.played.push({ token, at: this.clock })
  }

  stopAll(): void {
    this.stoppedCount++
  }

  playedTexts(): string[] {
    return this.played.map((p) => p.token.text)
  }

  playedCountFor(tokenText: string): number {
    return this.played.filter((p) => p.token.text === tokenText).length
  }
}
