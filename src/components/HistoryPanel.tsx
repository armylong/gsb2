import { useMemo } from 'react'
import type { HistoryEntry, AppliedSpanRecord } from '../state/types'
import { replaySegments, lcsDiff, type AppliedSpan } from '../engine/diff'

interface Props {
  history: HistoryEntry[]
  onUndo: (entryId: string) => void
  onJump: (target: { ruleId: string; labelId: string; matchId: string }) => void
}

export function HistoryPanel({ history, onUndo, onJump }: Props) {
  return (
    <section className="panel history-panel" aria-label="应用记录与撤销">
      <header className="panel-head">
        <h2>应用记录（每批可一次撤销）</h2>
      </header>
      {history.length === 0 ? (
        <p className="empty-hint">
          还没有应用过替换。勾选命中后点击“应用所选”，这里会保留前后稿对照。
        </p>
      ) : (
        <ol className="history-list">
          {history.map((entry) => (
            <HistoryRow key={entry.id} entry={entry} onUndo={onUndo} onJump={onJump} />
          ))}
        </ol>
      )}
    </section>
  )
}

function HistoryRow({
  entry,
  onUndo,
  onJump,
}: {
  entry: HistoryEntry
  onUndo: (id: string) => void
  onJump: Props['onJump']
}) {
  const spans: AppliedSpan[] = useMemo(
    () =>
      entry.spans.map((s: AppliedSpanRecord) => ({
        ...s,
        labelId: entry.labelId,
      })),
    [entry],
  )

  const beforeSegments = useMemo(() => replaySegments(entry.before, spans), [entry.before, spans])
  const { stat } = useMemo(() => lcsDiff(entry.before, entry.after), [entry.before, entry.after])
  const time = new Date(entry.timestamp).toLocaleString('zh-CN', { hour12: false })

  return (
    <li className="history-row">
      <div className="history-meta">
        <strong>{entry.labelTitle}</strong>
        <span className="history-time">{time}</span>
        <span className="diff-stat">
          删 {stat.removed} 字 / 增 {stat.added} 字 · {entry.spans.length} 处
        </span>
        <button type="button" className="btn btn-mini" onClick={() => onUndo(entry.id)}>
          ↩ 整批撤销
        </button>
      </div>
      <div className="diff-grid">
        <div className="diff-col">
          <h4>应用前</h4>
          <p className="diff-text">
            {beforeSegments.map((seg, i) =>
              seg.kind === 'same' ? (
                <span key={i}>{seg.text}</span>
              ) : (
                <button
                  key={i}
                  type="button"
                  className="diff-btn diff-old"
                  title="跳回对应规则与原展签"
                  onClick={() =>
                    onJump({
                      ruleId: seg.ruleId,
                      labelId: entry.labelId,
                      matchId: seg.matchId,
                    })
                  }
                >
                  {seg.zeroLength ? <span className="zero-caret">⌇</span> : seg.text}
                </button>
              ),
            )}
          </p>
        </div>
        <div className="diff-col">
          <h4>应用后</h4>
          <p className="diff-text">
            {spans.length === 0 ? (
              entry.after
            ) : (
              <AfterView before={entry.before} after={entry.after} spans={spans} onJump={onJump} entry={entry} />
            )}
          </p>
        </div>
      </div>
    </li>
  )
}

/** 应用后视图：按新稿顺序渲染，插入片段同样可点击跳转 */
function AfterView({
  after,
  spans,
  onJump,
  entry,
}: {
  before: string
  after: string
  spans: AppliedSpan[]
  onJump: Props['onJump']
  entry: HistoryEntry
}) {
  const sorted = [...spans].sort((a, b) => a.start - b.start)
  const nodes: React.ReactNode[] = []
  let cursorOld = 0
  let cursorNew = 0
  let key = 0

  for (const s of sorted) {
    // 旧稿中两段改动之间的公共文字，在新稿里位置相同
    const gap = s.start - cursorOld
    if (gap > 0) {
      nodes.push(<span key={key++}>{after.slice(cursorNew, cursorNew + gap)}</span>)
      cursorNew += gap
    }
    nodes.push(
      <button
        key={key++}
        type="button"
        className="diff-btn diff-new"
        title="跳回对应规则与原展签"
        onClick={() =>
          onJump({ ruleId: s.ruleId, labelId: entry.labelId, matchId: s.matchId })
        }
      >
        {s.newText === '' ? <span className="zero-caret">⌇</span> : s.newText}
      </button>,
    )
    cursorNew += s.newText.length
    cursorOld = s.end
  }
  nodes.push(<span key={key++}>{after.slice(cursorNew)}</span>)
  return <>{nodes}</>
}
