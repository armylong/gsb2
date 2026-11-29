import type { Routine, Timeline } from '../types';

interface BeatTableProps {
  routine: Routine;
  timeline: Timeline;
  currentGlobalBeat: number;
  onSeek: (globalBeat: number) => void;
}

export function BeatTable({ routine, timeline, currentGlobalBeat, onSeek }: BeatTableProps) {
  const passes = routine.passes;

  const conflictsByBeat = new Map<number, Timeline['conflicts']>();
  for (const c of timeline.conflicts) {
    const list = conflictsByBeat.get(c.globalBeat) ?? [];
    list.push(c);
    conflictsByBeat.set(c.globalBeat, list);
  }
  const warningsByKey = new Map<string, Timeline['warnings']>();
  for (const w of timeline.warnings) {
    // 警告挂在该段第一拍上
    const firstBeat = timeline.frames.find(
      (f) => f.passId === w.passId && f.segmentId === w.segmentId && f.kind === 'move',
    )?.globalBeat;
    if (firstBeat == null) continue;
    const key = `${firstBeat}:${w.dancerId}`;
    const list = warningsByKey.get(key) ?? [];
    list.push(w);
    warningsByKey.set(key, list);
  }

  return (
    <div className="beat-table-wrap">
      <table className="beat-table">
        <thead>
          <tr>
            <th rowSpan={2}>遍次 / 拍</th>
            {routine.dancers.map((d) => (
              <th key={d.id} style={{ color: d.color }}>{d.name}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {passes.map((pass) => {
            const frames = timeline.frames.filter((f) => f.passId === pass.id);
            return frames.map((frame) => {
              const isCurrent = frame.globalBeat === currentGlobalBeat;
              return (
                <tr key={frame.globalBeat} className={isCurrent ? 'current' : ''}>
                  <td
                    className="clickable"
                    onClick={() => onSeek(frame.globalBeat)}
                    title={frame.label}
                  >
                    {frame.beatInSegment === 1 ? `${pass.name} · ` : ''}
                    {frame.globalBeat}
                    <span className="muted small"> ({frame.kind === 'hold' ? '保持' : `段${frame.beatInSegment}`})</span>
                  </td>
                  {routine.dancers.map((d) => {
                    const df = frame.dancers[d.id];
                    const conflicts = conflictsByBeat.get(frame.globalBeat)?.filter((c) => c.a === d.id || c.b === d.id) ?? [];
                    const warnings = warningsByKey.get(`${frame.globalBeat}:${d.id}`) ?? [];
                    let content: React.ReactNode = '';
                    if (!df || !df.pos) {
                      content = <span className="muted">—</span>;
                    } else if (df.status === 'entering') {
                      content = <span className="ok-text">入</span>;
                    } else if (df.status === 'exiting') {
                      content = <span className="warn-text">退</span>;
                    } else {
                      content = (
                        <span>
                          {df.pos.x.toFixed(1)},{df.pos.y.toFixed(1)}
                          {df.source === 'override' && <sup className="warn-text">改</sup>}
                          {df.source === 'swap' && <sup style={{ color: '#c792ea' }}>换</sup>}
                        </span>
                      );
                    }
                    return (
                      <td
                        key={d.id}
                        className={`clickable ${conflicts.length ? 'conflict-cell' : ''} ${warnings.length ? 'warn-cell' : ''}`}
                        onClick={() => onSeek(frame.globalBeat)}
                        title={
                          conflicts.length
                            ? `冲突:${conflicts.map((c) => `${c.a}×${c.b}`).join('、')}`
                            : warnings.map((w) => w.message).join(';')
                        }
                      >
                        {conflicts.length ? '⚠' : warnings.length ? '✋' : content}
                      </td>
                    );
                  })}
                </tr>
              );
            });
          })}
        </tbody>
      </table>
      <div className="legend" style={{ paddingTop: 8 }}>
        <span className="danger-text">⚠ 同拍过近</span>
        <span className="warn-text">✋ 缺入口/入口问题(悬停看说明)</span>
        <span><sup className="warn-text">改</sup>=单独改动</span>
        <span><sup style={{ color: '#c792ea' }}>换</sup>=终点互换</span>
        <span className="ok-text">入=该拍入场</span>
        <span className="warn-text">退=该拍退场</span>
      </div>
    </div>
  );
}
