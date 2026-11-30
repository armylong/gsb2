import { useCallback, useEffect, useState } from 'react'

const STORAGE_KEY = 'rubbing-demo-stash-v1'

function readStored(): string[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** 候选暂存：跨筛选条件保留，刷新页面也不丢（localStorage 仅存虚构编号） */
export function useStash() {
  const [rowIds, setRowIds] = useState<string[]>(readStored)

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rowIds))
    } catch {
      /* 隐私模式等场景下静默失败 */
    }
  }, [rowIds])

  const toggle = useCallback((rowId: string) => {
    setRowIds((prev) => (prev.includes(rowId) ? prev.filter((id) => id !== rowId) : [...prev, rowId]))
  }, [])

  const remove = useCallback((rowId: string) => {
    setRowIds((prev) => prev.filter((id) => id !== rowId))
  }, [])

  const clear = useCallback(() => setRowIds([]), [])

  return { rowIds, toggle, remove, clear, has: (id: string) => rowIds.includes(id) }
}
