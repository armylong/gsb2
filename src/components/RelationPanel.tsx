import { useMemo, useState } from 'react';
import { useStore } from '../store/StoreContext';
import { newId } from '../store/reducer';
import { cycleIntroducedBy, previewTightening, wouldCreateCycle } from '../core/graph';
import { formatOrdinalRange } from '../core/dates';

/** 关系面板：录入先后关系、预览收紧效果、不相容时展示事件链并撤回 */
export function RelationPanel({ onOpenEvent }: { onOpenEvent: (id: string) => void }) {
  const { shape, dispatch, analysis } = useStore();
  const { events, relations, sources } = shape.state;
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [note, setNote] = useState('');
  const [rejected, setRejected] = useState<null | {
    before: string;
    after: string;
    chain: string[];
  }>(null);

  const eventTitle = (id: string) => events.find((e) => e.id === id)?.title ?? id;

  const tightening = useMemo(() => {
    if (!before || !after || before === after) return [];
    if (wouldCreateCycle(events, relations, before, after)) return [];
    return previewTightening(events, relations, before, after);
  }, [before, after, events, relations]);

  const submit = () => {
    if (!before || !after || before === after) return;
    if (wouldCreateCycle(events, relations, before, after)) {
      const chain = cycleIntroducedBy(events, relations, before, after) ?? [before, after];
      setRejected({ before, after, chain });
      return;
    }
    dispatch({
      type: 'addRelation',
      relation: {
        id: newId('r'),
        before,
        after,
        sourceId: sourceId || undefined,
        note: note.trim() || undefined,
      },
    });
    setBefore('');
    setAfter('');
    setNote('');
    setRejected(null);
  };

  return (
    <div className="panel">
      <h3>先后关系</h3>

      {analysis.cycles.length > 0 && (
        <div className="danger-box">
          <b>检测到 {analysis.cycles.length} 组循环矛盾：</b>
          {analysis.cycles.map((c, i) => (
            <div key={i} className="cycle-chain">
              {c.map((id, j) => (
                <span key={id}>
                  <button className="link danger" onClick={() => onOpenEvent(id)}>{eventTitle(id)}</button>
                  {j < c.length - 1 ? ' → ' : ''}
                </span>
              ))}
              → <span className="muted">回到起点</span>
            </div>
          ))}
          <div className="hint">环上事件不参与范围收紧，需删除环中至少一条关系才能解除。</div>
        </div>
      )}

      <div className="form">
        <h4>录入新关系</h4>
        <div className="relation-input">
          <select value={before} onChange={(e) => setBefore(e.target.value)}>
            <option value="">选择较早事件…</option>
            {events.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
          <span className="arrow">早于</span>
          <select value={after} onChange={(e) => setAfter(e.target.value)}>
            <option value="">选择较晚事件…</option>
            {events.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </div>
        <select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
          <option value="">依据资料（可选）</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <input placeholder="备注，如：搬家以后才收到回信" value={note} onChange={(e) => setNote(e.target.value)} />

        {before && after && before !== after && tightening.length > 0 && (
          <div className="preview-box">
            <b>保存后允许范围的收紧：</b>
            {tightening.map((t) => (
              <div key={t.id} className="tight-row">
                <button className="link" onClick={() => onOpenEvent(t.id)}>{eventTitle(t.id)}</button>
                <span className="range-change">
                  {formatOrdinalRange(t.fromLow, t.fromHigh)}
                  <i> → </i>
                  <b>{formatOrdinalRange(t.toLow, t.toHigh)}</b>
                </span>
              </div>
            ))}
          </div>
        )}
        {before && after && before !== after && tightening.length === 0 && !wouldCreateCycle(events, relations, before, after) && (
          <div className="hint">该关系不会进一步收紧任何事件的范围（仍会保存作为依据）。</div>
        )}

        <button className="btn btn-primary" onClick={submit} disabled={!before || !after || before === after}>
          保存关系
        </button>
      </div>

      {rejected && (
        <div className="conflict-dialog">
          <h4>⛔ 该关系与已有关系不相容，已阻止录入</h4>
          <p>
            「{eventTitle(rejected.before)} 早于 {eventTitle(rejected.after)}」会形成循环，
            相关事件链如下：
          </p>
          <div className="cycle-chain">
            {rejected.chain.map((id, j) => (
              <span key={id}>
                <button className="link danger" onClick={() => onOpenEvent(id)}>{eventTitle(id)}</button>
                {j < rejected.chain.length - 1 && ' → '}
              </span>
            ))}
            → <span className="muted">回到起点</span>
          </div>
          <div className="field-row">
            <button className="btn" onClick={() => setRejected(null)}>撤回这次编辑</button>
            <button
              className="btn-link"
              onClick={() => {
                // 改方向是常见的纠错路径：交换两端后重新检查
                setBefore(rejected.after);
                setAfter(rejected.before);
                setRejected(null);
              }}
            >
              交换方向重试
            </button>
          </div>
        </div>
      )}

      <h4>全部关系（{relations.length}）</h4>
      <div className="relation-list">
        {relations.map((r) => {
          const cyclic = analysis.cycles.some((c) => c.includes(r.before) && c.includes(r.after));
          return (
            <div key={r.id} className={`relation-row ${cyclic ? 'conflict' : ''}`}>
              <button className="link" onClick={() => onOpenEvent(r.before)}>{eventTitle(r.before)}</button>
              <span className="arrow">早于</span>
              <button className="link" onClick={() => onOpenEvent(r.after)}>{eventTitle(r.after)}</button>
              {r.note && <small className="muted"> {r.note}</small>}
              {r.sourceId && (
                <small className="muted"> · {sources.find((s) => s.id === r.sourceId)?.title ?? r.sourceId}</small>
              )}
              <button className="btn-link danger" onClick={() => dispatch({ type: 'deleteRelation', relationId: r.id })}>
                删除
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
