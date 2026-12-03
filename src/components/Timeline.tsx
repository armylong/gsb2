import type { DrillStore } from '../store'
import type { EventKind } from '../types'

const EVENT_COLOR: Record<EventKind, string> = {
  firstTouch: 'var(--c-touch)',
  jointHold: 'var(--c-joint)',
  fullRelease: 'var(--c-release)',
  drop: 'var(--critical)',
}

const EVENT_NAME: Record<EventKind, string> = {
  firstTouch: '首次接触',
  jointHold: '共同持棒',
  fullRelease: '完全松开',
  drop: '掉棒',
}

export function Timeline({ store }: { store: DrillStore }) {
  const { lane, frameIndex, setFrameIndex, attemptResults, diffPair, toggleDiff } = store
  const frames = lane.frames
  const last = frames.length - 1

  // 汇总每帧上的事件色点
  const frameEvents = new Map<number, EventKind[]>()
  attemptResults.forEach((r) =>
    r.events.forEach((e) => {
      for (let i = e.earliest; i <= e.latest; i++) {
        const arr = frameEvents.get(i) ?? []
        if (!arr.includes(e.kind)) arr.push(e.kind)
        frameEvents.set(i, arr)
      }
    }),
  )

  const diffClass = (i: number) => {
    if (!diffPair) return ''
    if (diffPair[0] === i && diffPair[0] === diffPair[1]) return 'diff-a'
    if (diffPair[0] === i) return 'diff-a'
    if (diffPair[1] === i) return 'diff-b'
    return ''
  }

  return (
    <div className="timeline">
      <div className="controls-row">
        <button
          className="tight"
          disabled={frameIndex === 0}
          onClick={() => setFrameIndex(frameIndex - 1)}
          aria-label="上一帧"
        >
          ◀ 上一帧
        </button>
        <button
          className="tight"
          disabled={frameIndex === last}
          onClick={() => setFrameIndex(frameIndex + 1)}
          aria-label="下一帧"
        >
          下一帧 ▶
        </button>
        <button className="tight" onClick={() => setFrameIndex(0)}>
          ⏮ 回到开头
        </button>
        <span className="hint">
          拖动或点选帧；再点相邻帧可做两帧对比（当前第 {frameIndex + 1} / {frames.length} 帧）
        </span>
      </div>

      <input
        type="range"
        min={0}
        max={last}
        step={1}
        value={frameIndex}
        onChange={(e) => setFrameIndex(Number(e.target.value))}
        aria-label="帧时间条"
      />

      <div className="frame-strip" role="list">
        {frames.map((f) => (
          <button
            key={f.id}
            className={`frame-btn ${frameIndex === f.index ? 'active' : ''} ${diffClass(f.index)}`}
            onClick={() => setFrameIndex(f.index)}
            onDoubleClick={() => toggleDiff(f.index)}
            title={`第 ${f.index + 1} 帧 · t=${f.t.toFixed(1)}s（双击加入对比）`}
          >
            帧{f.index + 1}
            <span className="ft">{f.t.toFixed(1)}s</span>
            <span className="ev-dots">
              {(frameEvents.get(f.index) ?? []).map((k) => (
                <span
                  key={k}
                  className="ev-dot"
                  style={{ background: EVENT_COLOR[k] }}
                  title={EVENT_NAME[k]}
                />
              ))}
            </span>
          </button>
        ))}
      </div>
      <div className="legend">
        {(Object.keys(EVENT_NAME) as EventKind[]).map((k) => (
          <span className="item" key={k}>
            <span className="sw" style={{ background: EVENT_COLOR[k], width: 8, height: 8, borderRadius: '50%' }} />
            {EVENT_NAME[k]}
          </span>
        ))}
        <span className="item">
          <span className="sw blocked" />
          遮挡帧（该侧无画面）
        </span>
      </div>
    </div>
  )
}
