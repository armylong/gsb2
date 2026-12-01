import { useMemo, useState } from 'react';
import { useStore } from '../store/StoreContext';
import { newId } from '../store/reducer';
import type { EventCitation, Source } from '../core/types';
import { previewSourceEdit, type AffectedChange } from '../core/changeset';
import { formatDating, formatOrdinalRange } from '../core/dates';

/** 资料面板：一份资料提到多个事件，保存前先预览所有受影响事件的范围变化 */
export function SourcePanel({
  focusSourceId,
  onOpenEvent,
}: {
  focusSourceId?: string;
  onOpenEvent: (id: string) => void;
}) {
  const { shape, dispatch } = useStore();
  const { sources } = shape.state;
  // 外部跳转时 App 会改变 key 触发重挂载，初值直接取焦点 prop
  const [editingId, setEditingId] = useState<string | null>(focusSourceId ?? null);

  return (
    <div className="panel">
      <h3>资料</h3>
      <button
        className="btn"
        onClick={() => setEditingId('__new__')}
      >
        ＋ 新建资料
      </button>

      <div className="source-list">
        {sources.map((s) => (
          <div key={s.id} className="source-card">
            <div className="cite-head">
              《{s.title}》
              <small>{s.kind} · {s.informant} · 提及 {s.citations.length} 个事件</small>
            </div>
            <pre className="source-text">{s.text}</pre>
            <div className="field-row">
              <button className="btn-link" onClick={() => setEditingId(s.id)}>编辑</button>
              <button
                className="btn-link danger"
                onClick={() => {
                  if (confirm(`删除资料《${s.title}》？依据它录入的关系也会一并删除。`)) {
                    dispatch({ type: 'deleteSource', sourceId: s.id });
                  }
                }}
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </div>

      {editingId && (
        <SourceEditor
          source={editingId === '__new__' ? null : sources.find((s) => s.id === editingId) ?? null}
          onClose={() => setEditingId(null)}
          onOpenEvent={onOpenEvent}
        />
      )}
    </div>
  );
}

function SourceEditor({
  source,
  onClose,
  onOpenEvent,
}: {
  source: Source | null;
  onClose: () => void;
  onOpenEvent: (id: string) => void;
}) {
  const { shape, dispatch } = useStore();
  const isNew = !source;
  const [title, setTitle] = useState(source?.title ?? '');
  const [kind, setKind] = useState<Source['kind']>(source?.kind ?? '访谈');
  const [informant, setInformant] = useState(source?.informant ?? '');
  const [text, setText] = useState(source?.text ?? '');
  const [citations, setCitations] = useState<EventCitation[]>(
    source ? structuredClone(source.citations) : []
  );

  const draft: Source = {
    id: source?.id ?? newId('s'),
    title: title.trim() || '未命名资料',
    kind,
    informant: informant.trim() || '不详',
    text,
    citations,
  };

  // 每次草稿变化都重新算影响预览（不提交）
  const preview = useMemo(
    () => previewSourceEdit(shape.state, draft),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [title, kind, informant, text, citations, shape.state]
  );
  const [deselected, setDeselected] = useState<Set<string>>(new Set());

  const addCitation = () =>
    setCitations((cs) => [...cs, { eventId: '', quote: '', dating: undefined }]);

  const updateCitation = (i: number, patch: Partial<EventCitation>) =>
    setCitations((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  const removeCitation = (i: number) =>
    setCitations((cs) => cs.filter((_, j) => j !== i));

  const save = () => {
    const cleanCitations = citations.filter((c) => c.eventId);
    const finalSource: Source = { ...draft, citations: cleanCitations };
    // 默认全部套用，用户在预览里取消勾选的事件不修改
    const acceptedEventIds = preview.apply
      .map((c) => c.eventId)
      .filter((id) => !deselected.has(id));
    dispatch({
      type: 'saveSource',
      source: finalSource,
      acceptedEventIds,
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <h3>{isNew ? '新建资料' : `编辑资料：${source!.title}`}</h3>
          <button className="btn-icon" onClick={onClose}>✕</button>
        </div>

        <div className="form">
          <label>标题<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <div className="field-row">
            <label>类型
              <select value={kind} onChange={(e) => setKind(e.target.value as Source['kind'])}>
                {(['访谈', '书信', '档案', '日记'] as const).map((k) => <option key={k}>{k}</option>)}
              </select>
            </label>
            <label>受访者/作者<input value={informant} onChange={(e) => setInformant(e.target.value)} /></label>
          </div>
          <label>资料原文
            <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          </label>

          <h4>提及的事件（{citations.length}）</h4>
          {citations.map((c, i) => (
            <CitationEditor key={i} citation={c} index={i} onChange={updateCitation} onRemove={removeCitation} />
          ))}
          <button className="btn" onClick={addCitation}>＋ 添加事件摘录</button>

          <ChangePreview
            preview={preview}
            deselected={deselected}
            setDeselected={setDeselected}
            onOpenEvent={onOpenEvent}
          />

          <div className="field-row">
            <button
              className="btn btn-primary"
              onClick={save}
              disabled={preview.conflict.length > 0}
              title={preview.conflict.length > 0 ? '请先处理冲突事件' : ''}
            >
              保存资料（{preview.apply.filter((c) => !deselected.has(c.eventId)).length} 项纪年变更将生效）
            </button>
            <button className="btn" onClick={onClose}>取消（撤回本次编辑）</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function CitationEditor({
  citation,
  index,
  onChange,
  onRemove,
}: {
  citation: EventCitation;
  index: number;
  onChange: (i: number, patch: Partial<EventCitation>) => void;
  onRemove: (i: number) => void;
}) {
  const { shape } = useStore();
  const [mode, setMode] = useState<'none' | 'exact' | 'range' | 'order'>(
    citation.dating?.kind ?? 'none'
  );

  const [y1, setY1] = useState(
    citation.dating && citation.dating.kind !== 'order' ? String(
      citation.dating.kind === 'exact' ? citation.dating.date.year : citation.dating.start.year
    ) : ''
  );
  const [m1, setM1] = useState(
    citation.dating?.kind === 'exact' ? String(citation.dating.date.month ?? '') :
    citation.dating?.kind === 'range' ? String(citation.dating.start.month ?? '') : ''
  );
  const [d1, setD1] = useState(
    citation.dating?.kind === 'exact' ? String(citation.dating.date.day ?? '') :
    citation.dating?.kind === 'range' ? String(citation.dating.start.day ?? '') : ''
  );
  const [y2, setY2] = useState(citation.dating?.kind === 'range' ? String(citation.dating.end.year) : '');
  const [m2, setM2] = useState(citation.dating?.kind === 'range' ? String(citation.dating.end.month ?? '') : '');
  const [d2, setD2] = useState(citation.dating?.kind === 'range' ? String(citation.dating.end.day ?? '') : '');

  const emitDating = (nextMode: typeof mode) => {
    setMode(nextMode);
    if (nextMode === 'none') {
      onChange(index, { dating: undefined });
      return;
    }
    if (nextMode === 'order') {
      onChange(index, { dating: { kind: 'order' } });
      return;
    }
    const build = (y: string, m: string, d: string) => {
      const year = Number.parseInt(y, 10);
      if (!Number.isFinite(year)) return null;
      return {
        year,
        ...(m.trim() ? { month: Number.parseInt(m, 10) } : {}),
        ...(d.trim() ? { day: Number.parseInt(d, 10) } : {}),
      };
    };
    if (nextMode === 'exact') {
      const p = build(y1, m1, d1);
      if (p) onChange(index, { dating: { kind: 'exact', date: p } });
    } else {
      const s = build(y1, m1, d1);
      const e = build(y2, m2, d2);
      if (s && e) onChange(index, { dating: { kind: 'range', start: s, end: e } });
    }
  };

  return (
    <div className="citation-editor">
      <div className="field-row">
        <select value={citation.eventId} onChange={(e) => onChange(index, { eventId: e.target.value })}>
          <option value="">选择事件…</option>
          {shape.state.events.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
        </select>
        <button className="btn-icon danger" onClick={() => onRemove(index)}>✕</button>
      </div>
      <textarea
        rows={2}
        placeholder="摘录原文"
        value={citation.quote}
        onChange={(e) => onChange(index, { quote: e.target.value })}
      />
      <div className="seg">
        {(['none', 'exact', 'range', 'order'] as const).map((m) => (
          <button key={m} className={`seg-btn ${mode === m ? 'active' : ''}`} onClick={() => emitDating(m)}>
            {m === 'none' ? '无日期说法' : m === 'exact' ? '确知日' : m === 'range' ? '范围' : '仅先后'}
          </button>
        ))}
      </div>
      {(mode === 'exact' || mode === 'range') && (
        <div className="date-inputs">
          <div className="date-triple">
            <input placeholder="年" value={y1} onChange={(e) => { setY1(e.target.value); setTimeout(() => emitDating(mode), 0); }} />
            <input placeholder="月" value={m1} onChange={(e) => { setM1(e.target.value); setTimeout(() => emitDating(mode), 0); }} />
            <input placeholder="日" value={d1} onChange={(e) => { setD1(e.target.value); setTimeout(() => emitDating(mode), 0); }} />
          </div>
          {mode === 'range' && (
            <div className="date-triple">
              <input placeholder="年" value={y2} onChange={(e) => { setY2(e.target.value); setTimeout(() => emitDating(mode), 0); }} />
              <input placeholder="月" value={m2} onChange={(e) => { setM2(e.target.value); setTimeout(() => emitDating(mode), 0); }} />
              <input placeholder="日" value={d2} onChange={(e) => { setD2(e.target.value); setTimeout(() => emitDating(mode), 0); }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ChangePreview({
  preview,
  deselected,
  setDeselected,
  onOpenEvent,
}: {
  preview: ReturnType<typeof previewSourceEdit>;
  deselected: Set<string>;
  setDeselected: (s: Set<string>) => void;
  onOpenEvent: (id: string) => void;
}) {
  const { shape } = useStore();
  const eventTitle = (id: string) => shape.state.events.find((e) => e.id === id)?.title ?? id;
  const toggle = (id: string) => {
    const next = new Set(deselected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setDeselected(next);
  };

  const Row = ({ c, locked }: { c: AffectedChange; locked?: boolean }) => (
    <div className={`change-row ${c.conflict ? 'conflict' : ''} ${locked ? 'locked' : ''}`}>
      <div>
        <button className="link" onClick={() => onOpenEvent(c.eventId)}>{eventTitle(c.eventId)}</button>
        {locked && <span className="lock-badge" title="已手工确认，资料编辑不会覆盖">🔒 已确认</span>}
        <div className="muted small">原始记载：{formatDating(c.oldDating)}</div>
        {c.newDating && <div className="small">资料新说法：{formatDating(c.newDating)}</div>}
      </div>
      {c.rangeChanged ? (
        <div className="range-change">
          {formatOrdinalRange(c.oldLow, c.oldHigh)} <i>→</i>{' '}
          <b>{formatOrdinalRange(c.newLow, c.newHigh)}</b>
        </div>
      ) : (
        <div className="muted small">允许范围不变</div>
      )}
      {!locked && !c.conflict && c.newDating && (
        <input
          type="checkbox"
          checked={!deselected.has(c.eventId)}
          onChange={() => toggle(c.eventId)}
          title="取消勾选则该事件不被本次编辑修改"
        />
      )}
    </div>
  );

  if (!preview.changes.some((c) => c.newDating)) {
    return <div className="hint">本资料没有给出任何事件的日期说法，保存不会改变事件纪年。</div>;
  }

  return (
    <div className="preview-box">
      <h4>保存前的影响预览</h4>

      {preview.apply.length > 0 && (
        <>
          <div className="preview-group-title">将套用的范围变化（{preview.apply.length}）</div>
          {preview.apply.map((c) => <Row key={c.eventId} c={c} />)}
        </>
      )}

      {preview.locked.length > 0 && (
        <>
          <div className="preview-group-title">已手工确认，不会被覆盖（{preview.locked.length}）</div>
          {preview.locked.map((c) => <Row key={c.eventId} c={c} locked />)}
        </>
      )}

      {preview.conflict.length > 0 && (
        <>
          <div className="preview-group-title danger">冲突，需单独处理（{preview.conflict.length}）</div>
          {preview.conflict.map((c) => (
            <div key={c.eventId}>
              <Row c={c} />
              <div className="danger small">原因：{c.conflictReason}</div>
            </div>
          ))}
          <div className="hint">请修改资料中的日期说法，或先到关系面板调整相关先后关系。</div>
        </>
      )}
    </div>
  );
}
