/**
 * 滚动锚定 keeper：
 * 列表内任何 DOM 高度变化（页骨架换成卡片、展开长说明等）发生后，
 * 以「参考线附近正在阅读的卡片」为锚，用其变化前后的视口位置差补偿滚动量，
 * 保证手上正在看的卡片不会因为上方内容变高而往下滑走。
 *
 * 与浏览器原生 overflow-anchor 的区别：这里锚定的是业务卡片 [data-card-id]，
 * 并且提供 pause/resume，让「返回定位」的主动滚动不会被误补偿。
 */
export class ScrollAnchorKeeper {
  private observer: MutationObserver | null = null
  private focusEl: HTMLElement | null = null
  private baselineTop = 0
  private rafId = 0
  private paused = false

  constructor(
    private readonly root: HTMLElement,
    private readonly isEnabled: () => boolean,
    /** 参考线距视口顶部的距离（避开固定顶栏） */
    private readonly lineOffset = 96,
  ) {}

  start(): void {
    this.observer = new MutationObserver(() => this.handleMutations())
    this.observer.observe(this.root, { childList: true, subtree: true })
    window.addEventListener('scroll', this.handleScroll, { passive: true })
    window.addEventListener('resize', this.handleScroll)
    this.measureFocus()
  }

  stop(): void {
    this.observer?.disconnect()
    this.observer = null
    window.removeEventListener('scroll', this.handleScroll)
    window.removeEventListener('resize', this.handleScroll)
    if (this.rafId) cancelAnimationFrame(this.rafId)
    this.rafId = 0
  }

  /** 主动定位（返回恢复）期间暂停补偿，定位完成后重新基线化 */
  setPaused(paused: boolean): void {
    this.paused = paused
    if (!paused) this.measureFocus()
  }

  /** 立即重新选取锚卡片并记录当前位置 */
  rebaseline(): void {
    this.measureFocus()
  }

  private cardElements(): HTMLElement[] {
    return Array.from(this.root.querySelectorAll<HTMLElement>('[data-card-id]'))
  }

  private measureFocus(): void {
    const line = this.lineOffset
    const cards = this.cardElements()
    let current: HTMLElement | null = null
    for (const el of cards) {
      const rect = el.getBoundingClientRect()
      if (rect.top <= line && rect.bottom > line) {
        current = el // 参考线穿过的卡片
        break
      }
      if (rect.top <= line) current = el // 否则取顶部已越过参考线的最后一张
    }
    if (!current && cards.length > 0) current = cards[0]
    this.focusEl = current
    if (current) this.baselineTop = current.getBoundingClientRect().top
  }

  private handleScroll = (): void => {
    if (this.rafId) return
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0
      this.measureFocus()
    })
  }

  private handleMutations(): void {
    if (this.paused || !this.isEnabled()) return
    if (!this.focusEl || !this.focusEl.isConnected) {
      this.measureFocus()
      return
    }
    const currentTop = this.focusEl.getBoundingClientRect().top
    const delta = currentTop - this.baselineTop
    if (Math.abs(delta) >= 1) {
      // 锚卡片被新内容推向下 → 向下补滚等量距离，使其回到原视口位置
      window.scrollBy(0, delta)
      this.baselineTop = this.focusEl.getBoundingClientRect().top
    }
  }
}
