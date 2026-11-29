import type { Frame, Routine, Timeline } from '../types';
import { nameOf, resolveFormation } from '../model/timeline';
import { sourceLabel } from '../model/export';

interface InfoPanelProps {
  routine: Routine;
  timeline: Timeline;
  frame: Frame | null;
  selectedDancerId: string | null;
  onSelectDancer: (id: string | null) => void;
  onLocateConflict: (globalBeat: number, segmentId: string) => void;
}

export function InfoPanel({ routine, timeline, frame, selectedDancerId, onSelectDancer, onLocateConflict }: InfoPanelProps) {
  const frameConflicts = frame ? timeline.conflicts.filter((c) => c.globalBeat === frame.globalBeat) : [];
  const pass = frame ? routine.passes.find((p) => p.id === frame.passId) : null;

  return (
    <div>
      <div className="panel-card">
        <h3>人员(点选后跨段看起点/落点)</h3>
        <div className="row">
          {routine.dancers.map((d) => (
            <button
              key={d.id}
              onClick={() => onSelectDancer(selectedDancerId === d.id ? null : d.id)}
              style={{
                borderColor: selectedDancerId === d.id ? d.color : undefined,
                color: selectedDancerId === d.id ? '#fff' : undefined,
                background: selectedDancerId === d.id ? d.color : undefined,
              }}
            >
              {d.name}
            </button>
          ))}
        </div>
        {selectedDancerId && (
          <DancerDetail routine={routine} timeline={timeline} frame={frame} dancerId={selectedDancerId} />
        )}
      </div>

      <div className="panel-card">
        <h3>本拍核对:{frame?.label ?? '-'}</h3>
        {frame && pass && (
          <>
            <div className="muted small">遍次:{pass.name}</div>
            {frameConflicts.length === 0 ? (
              <div className="ok-text" style={{ marginTop: 6 }}>本拍没有过近冲突</div>
            ) : (
              <ul className="item-list" style={{ marginTop: 6 }}>
                {frameConflicts.map((c, i) => (
                  <li key={i} className="danger" onClick={() => onLocateConflict(c.globalBeat, c.segmentId)}>
                    <b>{nameOf(routine, c.a)} × {nameOf(routine, c.b)}</b>
                    <div className="small muted">
                      距离 {c.distance.toFixed(2)}(阈值 {routine.collisionThreshold}) · {c.frameLabel} · 点击定位到该段
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="row" style={{ marginTop: 8 }}>
              {routine.dancers.map((d) => {
                const df = frame.dancers[d.id];
                return (
                  <span key={d.id} className="tag" title={df && df.pos ? `来源:${sourceLabel(df.source)}` : '台下'}>
                    <span style={{ color: d.color }}>●</span> {d.name}
                    {!df?.pos ? ' 台下' : df.status === 'entering' ? ' 入场中' : df.status === 'exiting' ? ' 退场中' : ''}
                    {df?.source && df.source !== 'shared' && df.pos ? ` · ${sourceLabel(df.source)}` : ''}
                  </span>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="panel-card">
        <h3>全部冲突({timeline.conflicts.length})与缺入口({timeline.warnings.length})</h3>
        <ul className="item-list">
          {timeline.conflicts.slice(0, 8).map((c, i) => (
            <li key={i} className="danger" onClick={() => onLocateConflict(c.globalBeat, c.segmentId)}>
              第{c.globalBeat}拍 {c.frameLabel}:{nameOf(routine, c.a)}×{nameOf(routine, c.b)}
              <div className="small muted">{routine.passes.find((p) => p.id === c.passId)?.name} · 点击跳转</div>
            </li>
          ))}
          {timeline.warnings.map((w, i) => (
            <li key={`w${i}`} className="warn" onClick={() => onLocateConflict(
              timeline.frames.find((f) => f.passId === w.passId && f.segmentId === w.segmentId && f.beatInSegment === w.beat)?.globalBeat ?? 1,
              w.segmentId,
            )}>
              {w.message}
              <div className="small muted">{routine.passes.find((p) => p.id === w.passId)?.name} · 点击到「遍次与进出场」修改</div>
            </li>
          ))}
          {timeline.conflicts.length === 0 && timeline.warnings.length === 0 && (
            <li className="muted">无</li>
          )}
        </ul>
      </div>

      <div className="panel-card">
        <h3>队形来源总览(公用 / 单独)</h3>
        {routine.passes.map((p) => (
          <div key={p.id} style={{ marginBottom: 8 }}>
            <div className="small" style={{ marginBottom: 4 }}>{p.name}</div>
            {routine.formations.map((f) => {
              const resolved = resolveFormation(routine, p, f.id);
              const entries = Object.entries(resolved.sources);
              return (
                <div key={f.id} className="small" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 3 }}>
                  <span className="muted">{f.name}:</span>
                  {entries.map(([dancerId, src]) => (
                    <span key={dancerId} className={`tag ${src}`}>{dancerId}·{sourceLabel(src)}</span>
                  ))}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function DancerDetail({
  routine,
  timeline,
  frame,
  dancerId,
}: {
  routine: Routine;
  timeline: Timeline;
  frame: Frame | null;
  dancerId: string;
}) {
  const passId = frame?.passId ?? routine.passes[0].id;
  const frames = timeline.frames.filter((f) => f.passId === passId);
  const rows: { beat: number; label: string; text: string; source: string }[] = [];
  let lastKey = '';
  for (const f of frames) {
    const df = f.dancers[dancerId];
    if (!df) continue;
    const key = `${df.pos?.x},${df.pos?.y},${df.status}`;
    if (key === lastKey) continue;
    lastKey = key;
    rows.push({
      beat: f.globalBeat,
      label: f.label,
      text: !df.pos
        ? '台下'
        : `${df.status === 'entering' ? '入场 ' : df.status === 'exiting' ? '退场 ' : ''}(${df.pos.x.toFixed(2)}, ${df.pos.y.toFixed(2)})`,
      source: sourceLabel(df.source),
    });
  }
  const first = rows.find((r) => !r.text.includes('台下'));
  const last = [...rows].reverse().find((r) => !r.text.includes('台下'));

  return (
    <div style={{ marginTop: 8 }}>
      <div className="small">
        本遍首个在台位置:<b>{first ? `第${first.beat}拍 ${first.text}` : '全程台下'}</b>
      </div>
      <div className="small">
        本遍落点:<b>{last ? `第${last.beat}拍 ${last.text}` : '无'}</b>
      </div>
      <div className="small muted" style={{ margin: '6px 0' }}>跨段变化明细(舞台上虚线即完整路线):</div>
      <div style={{ maxHeight: 200, overflow: 'auto' }}>
        {rows.map((r) => (
          <div key={r.beat} className="small" style={{ padding: '2px 0', borderBottom: '1px solid var(--line)' }}>
            第{r.beat}拍 {r.label}:{r.text} <span className="tag">{r.source}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
