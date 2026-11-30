import { useState } from 'react'
import { useNotes } from '../state/NotesContext'

// 私人记号编辑: 只写 localStorage, 不出现在任何分享链接里
export default function NoteEditor({ plaqueId }: { plaqueId: string }) {
  const { getNote, setNote, clearNote } = useNotes()
  const [draft, setDraft] = useState(() => getNote(plaqueId))
  const saved = getNote(plaqueId)

  return (
    <section className="notes-box" aria-label="私人记号">
      <label htmlFor="note-input">私人记号(仅本机保存)</label>
      <textarea
        id="note-input"
        value={draft}
        placeholder="例如: 想和「见山」做书风对照; 下次细看落款…"
        onChange={(e) => setDraft(e.target.value)}
      />
      <p className="notes-hint">
        记号只存在这个浏览器的 localStorage, 复制分享链接不会带走; 别人打开同一链接看到的是公开资料与展示选项。
      </p>
      <div className="notes-actions">
        <button
          type="button"
          className="btn primary"
          onClick={() => setNote(plaqueId, draft)}
        >
          保存记号
        </button>
        {saved && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              clearNote(plaqueId)
              setDraft('')
            }}
          >
            删除记号
          </button>
        )}
      </div>
    </section>
  )
}
