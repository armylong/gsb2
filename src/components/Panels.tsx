import { useState } from 'react'
import type {
  AnalysisResult,
  Station,
  TimetableData,
  TimetableSnapshot,
  TrackChoice,
  Train,
} from '../model/types'
import { fmtTime } from '../model/time'
import type { DiffResult } from '../model/snapshot'

const KIND_LABEL: Record<string, string> = {
  headway: '同向追踪过近',
  headon: '相向区间碰面',
  station: '站内空位不足',
}

export function ConflictPanel({
  analysis,
  activeConflictId,
  onPick,
  trainName,
}: {
  analysis: AnalysisResult
  activeConflictId: string | null
  onPick: (id: string | null) => void
  trainName: (id: string) => string
}) {
  return (
    <div className="card">
      <h2>
        冲突提示（{analysis.conflicts.length}）
        <span className="muted" style={{ fontWeight: 400, marginLeft: 8 }}>
          点条目高亮两车与相撞时段
        </span>
      </h2>
      {analysis.conflicts.length === 0 ? (
        <div className="empty-hint">当前运行图没有冲突。</div>
      ) : (
        <div className="conflict-list">
          {analysis.conflicts.map((c) => (
            <button
              key={c.id}
              className={`conflict-item border-${c.kind} ${activeConflictId === c.id ? 'active' : ''}`}
              onClick={() => onPick(activeConflictId === c.id ? null : c.id)}
            >
              <div className={`kind kind-${c.kind}`}>
                {KIND_LABEL[c.kind]} · {c.locationLabel}
              </div>
              <div className="msg">{c.message}</div>
              <div className="time">
                {fmtTime(c.startMin)} – {fmtTime(c.endMin)}
                {'　'}
                {trainName(c.trainA)} × {trainName(c.trainB)}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function TurnPanel({
  analysis,
  stationName,
  trainName,
  onPickTrain,
}: {
  analysis: AnalysisResult
  stationName: (id: string) => string
  trainName: (id: string) => string
  onPickTrain: (id: string) => void
}) {
  if (analysis.turnWarnings.length === 0) return null
  return (
    <div className="card">
      <h2>模型车折返告警</h2>
      {analysis.turnWarnings.map((w) => (
        <div className="turn-item" key={w.id}>
          <strong>车号 {w.equipment}</strong>：{trainName(w.firstTrain)} 到达 {stationName(w.stationId)}{' '}
          {fmtTime(w.firstArrive)}，后程 {trainName(w.secondTrain)} {fmtTime(w.secondDepart)} 就要发车。
          <br />
          掉头需 {w.required} 分钟，实际只有 {w.available} 分钟，<strong>差 {w.shortBy} 分钟</strong>。
          后程时刻未被自动修改——
          <button
            style={{ padding: '2px 8px', fontSize: 12, marginLeft: 4 }}
            onClick={() => onPickTrain(w.secondTrain)}
          >
            查看 {trainName(w.secondTrain)}
          </button>
        </div>
      ))}
    </div>
  )
}

export function TrainDetail({
  data,
  train,
  onEditDwell,
  onEditTrack,
  onNudge,
  conflictTrainIds,
}: {
  data: TimetableData
  train: Train | null
  onEditDwell: (trainId: string, stopIndex: number, dwell: number, scope: 'station' | 'cascade') => void
  onEditTrack: (trainId: string, stopIndex: number, track: TrackChoice | null) => void
  onNudge: (trainId: string, delta: number) => void
  conflictTrainIds: Set<string>
}) {
  const [scope, setScope] = useState<'station' | 'cascade'>('cascade')
  if (!train) {
    return (
      <div className="card">
        <h2>车次详情</h2>
        <div className="empty-hint">点图上的折线或圆点，查看该车在各站的到开时刻并修改停留时间。</div>
      </div>
    )
  }
  const station = (id: string): Station => data.stations.find((s) => s.id === id)!
  const inConflict = conflictTrainIds.has(train.id)

  return (
    <div className="card">
      <h2>
        车次 {train.code}（{train.direction === 'down' ? '下行' : '上行'}）
        {inConflict && <span className="kind-headon" style={{ marginLeft: 8 }}>涉及冲突</span>}
      </h2>
      <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
        模型车 {train.equipment}
        {train.turnMin > 0 && ` · 尽头站折返需 ${train.turnMin} 分钟`}
      </div>
      <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
        <button onClick={() => onNudge(train.id, -1)}>提前 1 分</button>
        <button onClick={() => onNudge(train.id, 1)}>延后 1 分</button>
      </div>
      <div className="segmented" style={{ marginBottom: 8 }}>
        <button className={scope === 'station' ? 'active' : ''} onClick={() => setScope('station')}>
          只改本站
        </button>
        <button className={scope === 'cascade' ? 'active' : ''} onClick={() => setScope('cascade')}>
          后续时刻一起挪
        </button>
      </div>
      <table className="detail-table">
        <thead>
          <tr>
            <th>车站</th>
            <th>到</th>
            <th>开</th>
            <th>停留(分)</th>
            <th>线路</th>
          </tr>
        </thead>
        <tbody>
          {train.stops.map((stop, i) => {
            const st = station(stop.stationId)
            const dwell = stop.depart - stop.arrive
            const isLast = i === train.stops.length - 1
            return (
              <tr key={stop.stationId} className="editable">
                <td>{st.name}</td>
                <td>{fmtTime(stop.arrive)}</td>
                <td>{isLast ? '—' : fmtTime(stop.depart)}</td>
                <td>
                  {isLast ? (
                    <span className="muted">终到</span>
                  ) : (
                    <input
                      className="dwell-input"
                      type="number"
                      min={0}
                      value={dwell}
                      onChange={(e) => {
                        const v = Number(e.target.value)
                        if (Number.isFinite(v)) onEditDwell(train.id, i, Math.max(0, v), scope)
                      }}
                    />
                  )}
                </td>
                <td>
                  <TrackPicker
                    station={st}
                    value={stop.track}
                    dwell={dwell}
                    onChange={(track) => onEditTrack(train.id, i, track)}
                  />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function TrackPicker({
  station,
  value,
  dwell,
  onChange,
}: {
  station: Station
  value: TrackChoice | null
  dwell: number
  onChange: (t: TrackChoice | null) => void
}) {
  const auto = value === null
  const canSiding = station.hasSiding && dwell > 0
  return (
    <div className="track-picker">
      <button className={auto ? 'active' : ''} onClick={() => onChange(null)} title="由系统按占用自动排路">
        自动
      </button>
      <button className={value === 'main' ? 'active' : ''} onClick={() => onChange('main')}>
        主线
      </button>
      <button
        className={value === 'siding' ? 'active' : ''}
        disabled={!canSiding}
        title={
          !station.hasSiding ? '该站没有副线' : dwell <= 0 ? '通过不停车，不能进副线' : '安排停进副线会让'
        }
        onClick={() => onChange('siding')}
      >
        副线
      </button>
    </div>
  )
}

export function SnapshotPanel({
  snapshots,
  compareId,
  diff,
  onSave,
  onDelete,
  onCompare,
}: {
  snapshots: TimetableSnapshot[]
  compareId: string | null
  diff: DiffResult | null
  onSave: (name: string) => void
  onDelete: (id: string) => void
  onCompare: (id: string | null) => void
}) {
  const [name, setName] = useState('')
  return (
    <div className="card">
      <h2>试排快照与对比</h2>
      <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
        <input
          className="dwell-input"
          style={{ width: '100%' }}
          placeholder="快照名称，如 方案甲"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          className="primary"
          onClick={() => {
            onSave(name.trim() || `试排 ${snapshots.length + 1}`)
            setName('')
          }}
        >
          另存
        </button>
      </div>
      {snapshots.length === 0 && <div className="empty-hint">还没有快照。另存后可并排对比冲突增减。</div>}
      {snapshots.map((s) => (
        <div className="snapshot-row" key={s.id}>
          <div className="name">
            <span>{s.name}</span>
            <span className="muted">
              {s.analysis.conflicts.length} 冲突 / {s.analysis.turnWarnings.length} 折返告警
            </span>
          </div>
          <div className="muted">{new Date(s.createdAt).toLocaleTimeString('zh-CN')}</div>
          <div className="actions">
            <button onClick={() => onCompare(compareId === s.id ? null : s.id)}>
              {compareId === s.id ? '停止对比' : '对比当前'}
            </button>
            <button onClick={() => onDelete(s.id)}>删除</button>
          </div>
        </div>
      ))}
      {diff && compareId && (
        <div style={{ marginTop: 8 }}>
          <div className="diff-line added">新增冲突 {diff.added.length} 条</div>
          {diff.added.map((c) => (
            <div className="diff-line added" key={c.id}>
              + {KIND_LABEL[c.kind]} · {c.locationLabel}（{fmtTime(c.startMin)}）
            </div>
          ))}
          <div className="diff-line removed">消失冲突 {diff.removed.length} 条</div>
          {diff.removed.map((c) => (
            <div className="diff-line removed" key={c.id}>
              − {KIND_LABEL[c.kind]} · {c.locationLabel}（{fmtTime(c.startMin)}）
            </div>
          ))}
          {diff.turnAdded.length > 0 && (
            <div className="diff-line added">新增折返告警 {diff.turnAdded.length} 条</div>
          )}
          {diff.turnRemoved.length > 0 && (
            <div className="diff-line removed">折返告警消除 {diff.turnRemoved.length} 条</div>
          )}
          {diff.added.length === 0 &&
            diff.removed.length === 0 &&
            diff.turnAdded.length === 0 &&
            diff.turnRemoved.length === 0 && (
              <div className="empty-hint">与快照相比，冲突集合没有变化。</div>
            )}
        </div>
      )}
    </div>
  )
}
