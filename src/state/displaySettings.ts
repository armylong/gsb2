import { useCallback, useEffect, useState } from 'react'

// 展示选项属于公开偏好: 既存本地, 也会写进分享链接 (?view=...), 收到链接的人看到同样的排版
export type ViewMode = 'card' | 'list' | 'compact'

const STORAGE_KEY = 'gp.display.v1'
const VALID: ViewMode[] = ['card', 'list', 'compact']

interface DisplaySettings {
  view: ViewMode
}

function readStorage(): DisplaySettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DisplaySettings>
      if (parsed.view && VALID.includes(parsed.view)) return { view: parsed.view }
    }
  } catch {
    /* fallthrough */
  }
  return { view: 'card' }
}

export function parseViewParam(value: string | null): ViewMode | null {
  return value && VALID.includes(value as ViewMode) ? (value as ViewMode) : null
}

export function useDisplaySettings(urlView: ViewMode | null) {
  const [stored, setStored] = useState<DisplaySettings>(readStorage)

  // URL 里的 view 优先(分享链接), 没有才用本地偏好
  const view: ViewMode = urlView ?? stored.view

  const setView = useCallback((next: ViewMode) => {
    setStored({ view: next })
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ view: next }))
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    document.documentElement.dataset.view = view
  }, [view])

  return { view, setView }
}
