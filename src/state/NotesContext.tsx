import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'

// 私人记号只落 localStorage, 不进 URL, 不随分享链接带走
const STORAGE_KEY = 'gp.notes.v1'

type NotesMap = Record<string, string>

interface NotesContextValue {
  notes: NotesMap
  getNote: (plaqueId: string) => string
  setNote: (plaqueId: string, text: string) => void
  clearNote: (plaqueId: string) => void
  hasNote: (plaqueId: string) => boolean
}

const NotesContext = createContext<NotesContextValue | null>(null)

function readStorage(): NotesMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as NotesMap) : {}
  } catch {
    return {}
  }
}

export function NotesProvider({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<NotesMap>(readStorage)

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(notes))
    } catch {
      // 隐私模式等场景写不进去时静默降级, 不影响浏览
    }
  }, [notes])

  const setNote = useCallback((plaqueId: string, text: string) => {
    setNotes((prev) => {
      const next = { ...prev }
      const trimmed = text.trim()
      if (trimmed) next[plaqueId] = trimmed
      else delete next[plaqueId]
      return next
    })
  }, [])

  const clearNote = useCallback((plaqueId: string) => {
    setNotes((prev) => {
      if (!(plaqueId in prev)) return prev
      const next = { ...prev }
      delete next[plaqueId]
      return next
    })
  }, [])

  const value = useMemo<NotesContextValue>(
    () => ({
      notes,
      getNote: (id) => notes[id] ?? '',
      hasNote: (id) => Boolean(notes[id]),
      setNote,
      clearNote,
    }),
    [notes, setNote, clearNote],
  )

  return <NotesContext.Provider value={value}>{children}</NotesContext.Provider>
}

export function useNotes(): NotesContextValue {
  const ctx = useContext(NotesContext)
  if (!ctx) throw new Error('useNotes 必须在 NotesProvider 内使用')
  return ctx
}
