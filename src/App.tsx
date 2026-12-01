import { useMemo, useState } from 'react'
import TimetableGraph, { type GraphSelection } from './components/TimetableGraph'
import { ConflictPanel, SnapshotPanel, TrainDetail, TurnPanel } from './components/Panels'
import { practiceSets } from './model/practiceData'
import { useTimetable } from './state/useTimetable'
import type { TimetableData } from './model/types'

type SetKey = 'A' | 'B'

export default function App() {
  const [setKey, setSetKey] = useState<SetKey>('A')
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () =>
      (document.documentElement.dataset.theme as 'light' | 'dark') ||
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  )
  const store = useTimetable(practiceSets.A)
  const [selection, setSelection] = useState<GraphSelection>({ trainId: null, stopIndex: null })
  const [activeConflictId, setActiveConflictId] = useState<string | null>(null)

  const source = practiceSets[setKey]
  const trainName = useMemo(() => {
    const map = new Map(store.data.trains.map((t) => [t.id, t.code]))
    return (id: string) => map.get(id) ?? id
  }, [store.data.trains])
  const stationName = useMemo(() => {
    const map = new Map(store.data.stations.map((s) => [s.id, s.name]))
    return (id: string) => map.get(id) ?? id
  }, [store.data.stations])

  const conflictTrainIds = useMemo(() => {
    const set = new Set<string>()
    for (const c of store.analysis.conflicts) {
      set.add(c.trainA)
      set.add(c.trainB)
    }
    return set
  }, [store.analysis.conflicts])

  const selectedTrain: TimetableData['trains'][number] | null = selection.trainId
    ? store.data.trains.find((t) => t.id === selection.trainId) ?? null
    : null

  function switchSet(key: SetKey) {
    setSetKey(key)
    store.resetTo(practiceSets[key])
    setSelection({ trainId: null, stopIndex: null })
    setActiveConflictId(null)
  }

  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light'
    setTheme(next)
    document.documentElement.dataset.theme = next
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1>模型铁路单线运行图（试排台）</h1>
        <span className="sub">拖动圆点改时刻 · 三类冲突分开报 · 快照对比</span>
        <div className="toolbar">
          <div className="segmented">
            <button className={setKey === 'A' ? 'active' : ''} onClick={() => switchSet('A')}>
              练习一·标准会让
            </button>
            <button className={setKey === 'B' ? 'active' : ''} onClick={() => switchSet('B')}>
              练习二·跨整点冲突
            </button>
          </div>
          <button onClick={store.undo} disabled={!store.canUndo}>
            撤销（{store.past.length}）
          </button>
          <button onClick={() => switchSet(setKey)}>重置本练习</button>
          <button onClick={toggleTheme}>{theme === 'light' ? '深色' : '浅色'}</button>
        </div>
      </header>

      <ul className="brief">
        <li>{source.brief}</li>
        {source.hints.map((h, i) => (
          <li key={i}>
            {i + 1}. {h}
          </li>
        ))}
      </ul>

      {store.lastError && <div className="error-banner">操作未生效：{store.lastError}</div>}

      <div className="layout">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <div className="card">
            <TimetableGraph
              data={store.data}
              analysis={store.analysis}
              selection={selection}
              activeConflictId={activeConflictId}
              onSelectTrain={(trainId, stopIndex) => {
                setSelection({ trainId, stopIndex })
                setActiveConflictId(null)
              }}
              onEditDwell={(trainId, stopIndex, dwell, scope) =>
                store.editDwell(trainId, stopIndex, dwell, scope)
              }
              onBeginDrag={store.beginTransaction}
              onEndDrag={store.endTransaction}
            />
            <div className="legend">
              <span className="item">
                <span className="swatch" style={{ background: 'var(--status-warning)' }} />
                同向追踪过近
              </span>
              <span className="item">
                <span className="swatch" style={{ background: 'var(--status-critical)' }} />
                相向区间碰面
              </span>
              <span className="item">
                <span className="swatch" style={{ background: 'var(--status-serious)' }} />
                站内空位不足
              </span>
              <span className="item">
                <span
                  className="swatch"
                  style={{ background: 'transparent', border: '2px dashed var(--text-muted)' }}
                />
                同一模型车折返车次
              </span>
            </div>
          </div>

          <ConflictPanel
            analysis={store.analysis}
            activeConflictId={activeConflictId}
            onPick={(id) => {
              setActiveConflictId(id)
              if (id) setSelection({ trainId: null, stopIndex: null })
            }}
            trainName={trainName}
          />
          <TurnPanel
            analysis={store.analysis}
            stationName={stationName}
            trainName={trainName}
            onPickTrain={(id) => setSelection({ trainId: id, stopIndex: null })}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <TrainDetail
            data={store.data}
            train={selectedTrain}
            onEditDwell={store.editDwell}
            onEditTrack={store.editTrack}
            onNudge={store.nudgeTrain}
            conflictTrainIds={conflictTrainIds}
          />
          <SnapshotPanel
            snapshots={store.snapshots}
            compareId={store.compareId}
            diff={store.diff}
            onSave={store.saveSnapshot}
            onDelete={store.deleteSnapshot}
            onCompare={store.compareSnapshot}
          />
        </div>
      </div>
    </div>
  )
}
