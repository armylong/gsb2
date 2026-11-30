/**
 * 「正在阅读」标记：阅读页每 1.5s 写一次 localStorage 心跳，
 * 清理面板据此判断某个版本是否正被打开，避免一键清理把正在看的正文删掉。
 */
export interface ReaderPresence {
  tabId: string
  themeId: string
  version: number
  ts: number
}

const PRESENCE_KEY = 'laundry-reader-presence'
const STALE_MS = 5000

function readAll(): ReaderPresence[] {
  try {
    const raw = localStorage.getItem(PRESENCE_KEY)
    return raw ? (JSON.parse(raw) as ReaderPresence[]) : []
  } catch {
    return []
  }
}

function writeAll(list: ReaderPresence[]) {
  localStorage.setItem(PRESENCE_KEY, JSON.stringify(list))
}

export function isVersionBeingRead(themeId: string, version: number, now = Date.now()): boolean {
  return readAll().some((p) => p.themeId === themeId && p.version === version && now - p.ts < STALE_MS)
}

export class PresenceHeartbeat {
  private timer: number | null = null
  private tabId = Math.random().toString(36).slice(2)

  start(themeId: string, version: number) {
    const beat = () => {
      const list = readAll().filter((p) => Date.now() - p.ts < STALE_MS && p.tabId !== this.tabId)
      list.push({ tabId: this.tabId, themeId, version, ts: Date.now() })
      writeAll(list)
    }
    beat()
    this.timer = window.setInterval(beat, 1500)
    // 页面被直接关闭时最后补一次心跳，让存储页在 STALE_MS 宽限期内仍能看到「正在阅读」
    window.addEventListener('beforeunload', beat)
  }

  stop() {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    // 不主动清除：同页内路由切换（阅读页 → 存储页）时，保留一个过期宽限期，由时间戳自然失效
  }
}
