import type { InjectionKey } from 'vue'

export interface ReadTracker {
  observe(el: Element): void
  unobserve(el: Element): void
  destroy(): void
}

export const READ_TRACKER_KEY: InjectionKey<ReadTracker> = Symbol('read-tracker')

/**
 * 基于 IntersectionObserver 的“真正浏览过”判定：
 * 卡片在滚动容器中露出足够高度并停留约 350ms，即标记为已读。
 * 键盘选择 / 跳转 / 点击会立即标记，不依赖可见性。
 */
export class ReadTrackerImpl implements ReadTracker {
  private io: IntersectionObserver | null = null
  private timers = new Map<string, number>()

  constructor(private readonly onRead: (id: string) => void) {}

  attachRoot(root: HTMLElement) {
    this.io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.eventId
          if (!id) continue
          if (entry.isIntersecting && entry.intersectionRect.height > 120) {
            if (!this.timers.has(id)) {
              const timer = window.setTimeout(() => {
                this.timers.delete(id)
                this.onRead(id)
              }, 350)
              this.timers.set(id, timer)
            }
          } else {
            const timer = this.timers.get(id)
            if (timer !== undefined) {
              window.clearTimeout(timer)
              this.timers.delete(id)
            }
          }
        }
      },
      { root, threshold: [0, 0.15, 0.5], rootMargin: '0px 0px -8% 0px' },
    )
  }

  observe(el: Element) {
    this.io?.observe(el)
  }

  unobserve(el: Element) {
    this.io?.unobserve(el)
  }

  destroy() {
    this.io?.disconnect()
    for (const t of this.timers.values()) window.clearTimeout(t)
    this.timers.clear()
  }
}
