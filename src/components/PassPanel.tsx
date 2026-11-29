import { useState } from 'react';
import type { Entry, Exit, Routine, Vec } from '../types';
import { getFormation, getSegment, resolveFormation } from '../model/timeline';
import { sourceLabel } from '../model/export';

interface PassPanelProps {
  routine: Routine;
  passId: string;
  onPassChange: (passId: string) => void;
  onSetOverride: (passId: string, formationId: string, dancerId: string, pos: Vec) => void;
  onClearOverride: (passId: string, formationId: string, dancerId: string) => void;
  onSetSwap: (passId: string, formationId: string, pair: [string, string] | null) => void;
  onSetExit: (passId: string, exit: Exit) => void;
  onRemoveExit: (passId: string, segmentId: string, dancerId: string) => void;
  onSetEntry: (passId: string, entry: Entry) => void;
  onRemoveEntry: (passId: string, segmentId: string, dancerId: string) => void;
}

export function PassPanel(p: PassPanelProps) {
  const { routine, passId } = p;
  const pass = routine.passes.find((x) => x.id === passId)!;
  const [swapA, setSwapA] = useState(routine.dancers[0].id);
  const [swapB, setSwapB] = useState(routine.dancers[1].id);

  return (
    <div>
      <div className="panel-card">
        <h3>遍次</h3>
        <div className="row">
          {routine.passes.map((x) => (
            <button key={x.id} className={x.id === passId ? 'primary' : ''} onClick={() => p.onPassChange(x.id)}>
              {x.name}
            </button>
          ))}
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>
          公用段(队形/中途站)改动会同时作用于以上每一遍;本页的调整只影响当前遍。
        </div>
      </div>

      {routine.formations.map((f) => {
        const resolved = resolveFormation(routine, pass, f.id);
        const override = pass.overrides.find((o) => o.formationId === f.id);
        return (
          <div className="panel-card" key={f.id}>
            <h3>《{f.name}》站位来源</h3>
            <table className="beat-table">
              <thead>
                <tr><th>人</th><th>本遍落点</th><th>来源</th><th>单独调整</th></tr>
              </thead>
              <tbody>
                {routine.dancers.map((d) => {
                  const pos = resolved.positions[d.id];
                  const src = resolved.sources[d.id];
                  const base = getFormation(routine, f.id).positions[d.id];
                  return (
                    <tr key={d.id}>
                      <td style={{ color: d.color }}>{d.name}</td>
                      <td>{pos ? `(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)})` : '台下'}</td>
                      <td><span className={`tag ${src}`}>{sourceLabel(src)}</span></td>
                      <td>
                        {base && (
                          <>
                            <button
                              className="small"
                              disabled={src === 'swap'}
                              onClick={() => {
                                const nx = Number(prompt('x(+舞台左/-舞台右):', String(pos?.x ?? base.x)));
                                const ny = Number(prompt('y(+台后/-台口):', String(pos?.y ?? base.y)));
                                if (Number.isFinite(nx) && Number.isFinite(ny)) {
                                  p.onSetOverride(passId, f.id, d.id, { x: nx, y: ny });
                                }
                              }}
                            >
                              改站位
                            </button>
                            {override?.positions[d.id] && (
                              <button className="small danger" onClick={() => p.onClearOverride(passId, f.id, d.id)}>
                                恢复公用
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="row" style={{ marginTop: 8 }}>
              <label className="small">双人终点互换:</label>
              <select value={swapA} onChange={(e) => setSwapA(e.target.value)}>
                {routine.dancers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <span>↔</span>
              <select value={swapB} onChange={(e) => setSwapB(e.target.value)}>
                {routine.dancers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <button
                className="small"
                disabled={swapA === swapB}
                onClick={() => p.onSetSwap(passId, f.id, [swapA, swapB])}
              >
                应用
              </button>
              {override?.swap && (
                <button className="small danger" onClick={() => p.onSetSwap(passId, f.id, null)}>
                  取消互换({override.swap[0]}×{override.swap[1]})
                </button>
              )}
            </div>
          </div>
        );
      })}

      <div className="panel-card">
        <h3>临时退场 / 再入场</h3>
        <div className="small muted">
          退场:从该段指定拍起不再参与路线核对;再入场只能从已登记的边界进。缺安排会在拍表用 ✋ 标出。
        </div>
        {routine.segments.map((seg) => (
          <SegmentExitEntry key={seg.id} routine={routine} passId={passId} segmentId={seg.id} p={p} />
        ))}
      </div>
    </div>
  );
}

function SegmentExitEntry({
  routine,
  passId,
  segmentId,
  p,
}: {
  routine: Routine;
  passId: string;
  segmentId: string;
  p: PassPanelProps;
}) {
  const seg = getSegment(routine, segmentId);
  const pass = routine.passes.find((x) => x.id === passId)!;
  const [dancerId, setDancerId] = useState(routine.dancers[0].id);
  const [beat, setBeat] = useState(2);
  const [boundaryId, setBoundaryId] = useState(routine.boundaries[0]?.id ?? '');

  return (
    <div style={{ borderTop: '1px solid var(--line)', paddingTop: 8, marginTop: 8 }}>
      <div className="small" style={{ marginBottom: 6 }}>《{seg.name}》({seg.beats} 拍)</div>
      <div className="row">
        <select value={dancerId} onChange={(e) => setDancerId(e.target.value)}>
          {routine.dancers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <label className="small">第</label>
        <input type="number" min={1} max={seg.beats} value={beat} onChange={(e) => setBeat(Number(e.target.value))} style={{ width: 52 }} />
        <label className="small">拍</label>
        <select value={boundaryId} onChange={(e) => setBoundaryId(e.target.value)}>
          {routine.boundaries.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <button className="small" onClick={() => p.onSetExit(passId, { segmentId, dancerId, atBeat: beat, boundaryId })}>
          设退场
        </button>
        <button className="small" onClick={() => p.onSetEntry(passId, { segmentId, dancerId, atBeat: beat, boundaryId })}>
          设入场
        </button>
      </div>
      <div className="small">
        {pass.exits.filter((e) => e.segmentId === segmentId).map((e) => (
          <div key={`e${e.dancerId}`} className="row">
            <span className="warn-text">退</span>
            <b style={{ color: routine.dancers.find((d) => d.id === e.dancerId)?.color }}>{e.dancerId}</b>
            第{e.atBeat}拍起不参与
            {e.boundaryId && ` · ${routine.boundaries.find((b) => b.id === e.boundaryId)?.name ?? '边界失效'}`}
            <button className="small danger" onClick={() => p.onRemoveExit(passId, segmentId, e.dancerId)}>删</button>
          </div>
        ))}
        {pass.entries.filter((e) => e.segmentId === segmentId).map((e) => (
          <div key={`n${e.dancerId}`} className="row">
            <span className="ok-text">入</span>
            <b style={{ color: routine.dancers.find((d) => d.id === e.dancerId)?.color }}>{e.dancerId}</b>
            第{e.atBeat}拍从 {routine.boundaries.find((b) => b.id === e.boundaryId)?.name ?? '边界失效'} 进
            <button className="small danger" onClick={() => p.onRemoveEntry(passId, segmentId, e.dancerId)}>删</button>
          </div>
        ))}
      </div>
    </div>
  );
}
