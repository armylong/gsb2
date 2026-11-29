import { useState } from 'react';
import type { Routine, Segment, Vec } from '../types';
import type { StageMode } from './StageView';
import { directionWord } from '../model/geometry';
import { getFormation, getSegment } from '../model/timeline';

interface EditPanelProps {
  routine: Routine;
  mode: StageMode;
  editingFormationId: string | null;
  editingSegmentId: string | null;
  onModeChange: (mode: StageMode, formationId?: string | null, segmentId?: string | null) => void;
  onThreshold: (v: number) => void;
  onRemoveWaypoint: (segmentId: string, waypointId: string) => void;
  onWaypointBeat: (segmentId: string, waypointId: string, beat: number) => void;
}

export function EditPanel(p: EditPanelProps) {
  const { routine, mode, editingFormationId, editingSegmentId } = p;
  return (
    <div>
      <div className="panel-card">
        <h3>编辑模式(播放时自动暂停,改完仍停在当前拍)</h3>
        <div className="row">
          <button
            className={mode === 'play' ? 'primary' : ''}
            onClick={() => p.onModeChange('play')}
          >
            播放核对
          </button>
        </div>
        <div className="muted small" style={{ margin: '6px 0' }}>队形站位(公用段,改动预览影响所有遍次):</div>
        <div className="row">
          {routine.formations.map((f) => (
            <button
              key={f.id}
              className={mode === 'edit-formation' && editingFormationId === f.id ? 'primary' : ''}
              onClick={() => p.onModeChange('edit-formation', f.id, null)}
            >
              {f.name}
            </button>
          ))}
        </div>
        <div className="muted small" style={{ margin: '6px 0' }}>中途站点(拖菱形改位置,点台面空白加站):</div>
        <div className="row">
          {routine.segments.map((s) => (
            <button
              key={s.id}
              className={mode === 'edit-waypoint' && editingSegmentId === s.id ? 'primary' : ''}
              onClick={() => p.onModeChange('edit-waypoint', null, s.id)}
            >
              {s.name}
            </button>
          ))}
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <label>冲突阈值</label>
          <input
            type="number"
            step={0.02}
            min={0.05}
            max={1}
            value={routine.collisionThreshold}
            onChange={(e) => p.onThreshold(Number(e.target.value))}
          />
          <span className="muted small">两人同拍距离小于该值即标冲突</span>
        </div>
      </div>

      {mode === 'edit-formation' && editingFormationId && (
        <FormationEditor routine={routine} formationId={editingFormationId} />
      )}
      {mode === 'edit-waypoint' && editingSegmentId && (
        <WaypointEditor
          routine={routine}
          segment={getSegment(routine, editingSegmentId)}
          onRemove={p.onRemoveWaypoint}
          onBeat={p.onWaypointBeat}
        />
      )}
    </div>
  );
}

function FormationEditor({ routine, formationId }: { routine: Routine; formationId: string }) {
  const formation = getFormation(routine, formationId);
  return (
    <div className="panel-card">
      <h3>《{formation.name}》站位表</h3>
      <div className="small muted">在舞台图上直接拖圆点;台下的人不出现在此队形。</div>
      <table className="beat-table" style={{ marginTop: 8 }}>
        <thead>
          <tr><th>人</th><th>x(+舞台左)</th><th>y(+台后)</th><th>状态</th></tr>
        </thead>
        <tbody>
          {routine.dancers.map((d) => {
            const pos: Vec | undefined = formation.positions[d.id];
            return (
              <tr key={d.id}>
                <td style={{ color: d.color }}>{d.name}</td>
                <td>{pos ? pos.x.toFixed(2) : '—'}</td>
                <td>{pos ? pos.y.toFixed(2) : '—'}</td>
                <td>{pos ? '在台' : <span className="muted">台下</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="small muted" style={{ marginTop: 8 }}>
        保持拍数:{formation.holdBeats} 拍
      </div>
    </div>
  );
}

function WaypointEditor({
  routine,
  segment,
  onRemove,
  onBeat,
}: {
  routine: Routine;
  segment: Segment;
  onRemove: (segmentId: string, waypointId: string) => void;
  onBeat: (segmentId: string, waypointId: string, beat: number) => void;
}) {
  const [dancerId, setDancerId] = useState(routine.dancers[0].id);
  const [atBeat, setAtBeat] = useState(Math.max(1, Math.min(segment.beats - 1, 2)));
  const from = getFormation(routine, segment.fromFormationId);
  const to = getFormation(routine, segment.toFormationId);

  return (
    <div className="panel-card">
      <h3>《{segment.name}》中途站({segment.beats} 拍)</h3>
      <div className="small muted">
        {from.name} → {to.name}。在舞台图空白处点击即可给所选的人加一个中途站。
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <label>给</label>
        <select value={dancerId} onChange={(e) => setDancerId(e.target.value)}>
          {routine.dancers.map((d) => (
            <option key={d.id} value={d.id}>{d.name}</option>
          ))}
        </select>
        <label>第</label>
        <input
          type="number"
          min={1}
          max={segment.beats - 1}
          value={atBeat}
          onChange={(e) => setAtBeat(Number(e.target.value))}
        />
        <label>拍加站(然后点台面)</label>
      </div>

      <div style={{ marginTop: 10 }}>
        {segment.waypoints.length === 0 && <div className="muted small">暂无中途站</div>}
        {segment.waypoints.map((w) => {
          const d = routine.dancers.find((x) => x.id === w.dancerId);
          const a = from.positions[w.dancerId];
          const b = to.positions[w.dancerId];
          return (
            <div key={w.id} className="row" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 6 }}>
              <span style={{ color: d?.color, fontWeight: 700 }}>{w.dancerId}</span>
              <label className="small">第</label>
              <input
                type="number"
                min={1}
                max={segment.beats - 1}
                value={w.atBeat}
                onChange={(e) => onBeat(segment.id, w.id, Number(e.target.value))}
                style={{ width: 52 }}
              />
              <label className="small">拍</label>
              <span className="small muted">
                ({w.pos.x.toFixed(2)}, {w.pos.y.toFixed(2)})
                {a && b && ` · 先往「${directionWord(a, w.pos)}」再往「${directionWord(w.pos, b)}」`}
              </span>
              <button className="danger small" onClick={() => onRemove(segment.id, w.id)}>删除</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
