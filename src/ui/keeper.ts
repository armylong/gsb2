/**
 * ScrollKeeper —— 滚动锚定器。
 *
 * 场景：用户离开底部向上阅读后，数据层会在上方插入迟到条目、
 * 更正会让已展开卡片变高、用户自己展开/收起卡片也会改变高度。
 * 所有这些都会让视口内的文字发生位移。
 *
 * 做法：在 DOM 更新前抓取“锚点卡片相对滚动容器视口顶部的距离”，
 * DOM 更新后把 scrollTop 补回相同距离，保证屏幕上的文字原地不动。
 */

export interface AnchorSnapshot {
  id: string
  /** 卡片顶边相对容器视口顶边的距离（px） */
  relTop: number
}

class ScrollKeeper {
  private el: HTMLElement | null = null
  private snapshot: AnchorSnapshot | null = null
  /** 程序化滚动期间抑制 scroll 事件的跟随判断 */
  programmaticUntil = 0

  attach(el: HTMLElement) {
    this.el = el
  }

  detach() {
    this.el = null
    this.snapshot = null
  }

  get scroller(): HTMLElement | null {
    return this.el
  }

  private cardEl(id: string): HTMLElement | null {
    if (!this.el) return null
    return this.el.querySelector<HTMLElement>(`[data-event-id="${CSS.escape(id)}"]`)
  }

  /** 选择锚点：优先当前选中卡片；否则取第一个与视口顶部相交/刚过顶的卡片 */
  private pickAnchor(selectedId?: string | null): HTMLElement | null {
    const el = this.el
    if (!el) return null
    const cards = Array.from(el.querySelectorAll<HTMLElement>('[data-event-id]'))
    if (cards.length === 0) return null
    if (selectedId) {
      const sel = cards.find((c) => c.dataset.eventId === selectedId)
      if (sel) return sel
    }
    const elTop = el.getBoundingClientRect().top
    const crossed = cards.find((c) => c.getBoundingClientRect().bottom > elTop + 6)
    return crossed ?? cards[0]
  }

  /** DOM 变更前调用：记录锚点位置，返回快照（可用于筛选回位记忆） */
  capture(selectedId?: string | null): AnchorSnapshot | null {
    const anchor = this.pickAnchor(selectedId)
    const el = this.el
    if (!anchor || !el) {
      this.snapshot = null
      return null
    }
    const cardRect = anchor.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    this.snapshot = {
      id: anchor.dataset.eventId!,
      relTop: cardRect.top - elRect.top,
    }
    return this.snapshot
  }

  /** DOM 变更后调用：补偿滚动位移。返回是否执行了补偿 */
  restore(): boolean {
    const el = this.el
    const snap = this.snapshot
    this.snapshot = null
    if (!el || !snap) return false
    const card = this.cardEl(snap.id)
    if (!card) return false
    const cardRect = card.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const relNow = cardRect.top - elRect.top
    const delta = relNow - snap.relTop
    if (Math.abs(delta) >= 0.5) {
      this.markProgrammatic()
      el.scrollTop += delta
      return true
    }
    return false
  }

  /** 把指定卡片放到容器视口的指定相对位置（用于筛选回位等） */
  placeAt(id: string, relTop: number) {
    const el = this.el
    const card = this.cardEl(id)
    if (!el || !card) return false
    const cardRect = card.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const relNow = cardRect.top - elRect.top
    this.markProgrammatic()
    el.scrollTop += relNow - relTop
    return true
  }

  /** 把卡片滚动到视口中央附近（跳转新条 / 定位更正） */
  centerCard(id: string, smooth = true) {
    const el = this.el
    const card = this.cardEl(id)
    if (!el || !card) return false
    const elRect = el.getBoundingClientRect()
    const cardRect = card.getBoundingClientRect()
    const target =
      el.scrollTop + (cardRect.top - elRect.top) - (el.clientHeight - cardRect.height) / 2
    this.markProgrammatic()
    el.scrollTo({ top: Math.max(0, target), behavior: smooth ? 'smooth' : 'auto' })
    return true
  }

  /** 最小幅度滚动，保证卡片完整可见（键盘上下移动用） */
  ensureVisible(id: string) {
    const el = this.el
    const card = this.cardEl(id)
    if (!el || !card) return
    const pad = 72 // 顶部留给 JumpBar/工具栏视觉余量
    const cardRect = card.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const top = cardRect.top - elRect.top
    const bottom = top + cardRect.height
    const viewH = el.clientHeight
    let delta = 0
    if (top < pad) delta = top - pad
    else if (bottom > viewH - 16) delta = bottom - (viewH - 16)
    if (delta !== 0) {
      this.markProgrammatic()
      el.scrollTop += delta
    }
  }

  scrollToBottom(smooth = false) {
    const el = this.el
    if (!el) return
    this.markProgrammatic()
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }

  scrollToRatio(ratio: number) {
    const el = this.el
    if (!el) return
    this.markProgrammatic()
    el.scrollTop = Math.max(0, (el.scrollHeight - el.clientHeight) * ratio)
  }

  /** 距底部距离 */
  distanceToBottom(): number {
    const el = this.el
    if (!el) return Infinity
    return el.scrollHeight - el.scrollTop - el.clientHeight
  }

  /** 视口中心在整个滚动内容中的比例（0=顶，1=底） */
  viewportCenterRatio(): number {
    const el = this.el
    if (!el || el.scrollHeight <= el.clientHeight) return 1
    return (el.scrollTop + el.clientHeight / 2) / el.scrollHeight
  }

  isProgrammaticScroll(): boolean {
    return performance.now() < this.programmaticUntil
  }

  private markProgrammatic() {
    // 程序化滚动后的短窗口内，忽略由此触发的 scroll 跟随翻转
    this.programmaticUntil = performance.now() + 120
  }
}

/** 全局单例：EventFeed 挂载时 attach，其余模块通过它驱动滚动 */
export const keeper = new ScrollKeeper()
