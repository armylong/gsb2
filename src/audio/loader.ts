import type { ClipDef } from './types'

/** 模拟的样音加载失败 */
export class AudioLoadError extends Error {
  constructor(
    public readonly clipId: string,
    message: string
  ) {
    super(message)
    this.name = 'AudioLoadError'
  }
}

/**
 * 假时间表加载器：
 * - 每个样音按 def.prepareMs 延迟兑现，模拟「有的声音准备得慢」；
 * - def.fail / failFirstAttempt 的样音会拒绝，模拟「有一个样音读不出」；
 * - 所有待兑现定时器都登记在案，closeCourse / 组件销毁式复位时 cancelAll，
 *   保证晚到的加载回调不会再触发任何声音。
 */
export class FakeAudioLoader {
  private timers = new Set<ReturnType<typeof setTimeout>>()

  /**
   * @param attempt 该样音的第几次加载尝试（从 1 开始），用于 failFirstAttempt
   */
  prepare(def: ClipDef, attempt: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer)
        if (def.fail || (def.failFirstAttempt && attempt === 1)) {
          reject(new AudioLoadError(def.id, def.failMessage ?? `样音「${def.title}」读取失败`))
          return
        }
        resolve()
      }, def.prepareMs)
      this.timers.add(timer)
    })
  }

  /** 取消全部尚未触发的假加载定时器（取消后 Promise 不再 settle） */
  cancelAll(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
  }

  get pendingCount(): number {
    return this.timers.size
  }
}
