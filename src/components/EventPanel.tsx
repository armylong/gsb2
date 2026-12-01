import { useState } from 'react';
import { useStore } from '../store/StoreContext';
import { newId } from '../store/reducer';
import type { ChronicleEvent, Dating } from '../core/types';
import { formatDating, formatOrdinalRange, parsePartialInput } from '../core/dates';

export function EventPanel({
  eventId,
  onClose,
  onOpenSource,
}: {
  eventId: string;
  onClose: () => void;
  onOpenSource: (sourceId: string) => void;
}) {
  const { shape, dispatch, analysis } = useStore();
  const event = shape.state.events.find((e) => e.id === eventId);
  const [editing, setEditing] = useState(false);
  if (!event) return null;
  const node = analysis.byId[eventId];
  const source = (id: string) => shape.state.sources.find((s) => s.id === id);

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>{event.title}</h3>
        <button className="btn-icon" onClick={onClose} title="关闭">✕</button>
      </div>

      <div className="field-row">
        <button
          className={`btn ${event.confirmed ? 'btn-primary' : ''}`}
          onClick={() => dispatch({ type: 'toggleConfirm', eventId })}
          title="手工确认后，资料编辑不会直接覆盖该事件"
        >
          {event.confirmed ? '✔ 已手工确认' : '标记为手工确认'}
        </button>
        <button
          className={`btn ${shape.state.selectedIds.includes(eventId) ? 'btn-primary' : ''}`}
          onClick={() => dispatch({ type: 'toggleSelect', eventId })}
        >
          {shape.state.selectedIds.includes(eventId) ? '☑ 已选中' : '☐ 选中（随导出保留）'}
        </button>
      </div>

      <section className="detail-block">
        <h4>时间信息（保留原始精度）</h4>
        <div className="kv"><span>原始记载</span><b>{formatDating(event.dating)}</b></div>
        <div className="kv">
          <span>允许范围</span>
          <b className={node.inCycle || node.infeasible ? 'danger' : ''}>
            {formatOrdinalRange(node.derivedLow, node.derivedHigh)}
          </b>
        </div>
        {node.intrinsicLow !== node.derivedLow || node.intrinsicHigh !== node.derivedHigh ? (
          <div className="hint highlight-hint">
            范围已被 {new Set([...node.lowFromRelations, ...node.highFromRelations]).size} 条先后关系收紧
            <ul>
              {[...new Set([...node.lowFromRelations, ...node.highFromRelations])].map((rid) => {
                const r = shape.state.relations.find((x) => x.id === rid);
                if (!r) return null;
                const a = shape.state.events.find((e) => e.id === r.before)?.title;
                const b = shape.state.events.find((e) => e.id === r.after)?.title;
                return <li key={rid}>{a} 早于 {b}{r.note ? `（${r.note}）` : ''}</li>;
              })}
            </ul>
          </div>
        ) : (
          <div className="hint">当前范围即资料原始说法，尚未被关系收紧。</div>
        )}
        {node.inCycle && <div className="danger-box">该事件在循环矛盾链上，任何收紧结果都不可信。</div>}
        {node.infeasible && <div className="danger-box">允许范围下界晚于上界，现有日期与关系互不相容。</div>}
      </section>

      <section className="detail-block">
        <h4>资料依据（点击跳转）</h4>
        {shape.state.sources
          .filter((s) => s.citations.some((c) => c.eventId === eventId))
          .map((s) => {
            const cite = s.citations.find((c) => c.eventId === eventId)!;
            return (
              <div key={s.id} className="cite-card">
                <div className="cite-head">
                  《{s.title}》· {s.informant}
                  <button className="btn-link" onClick={() => onOpenSource(s.id)}>打开资料 ↗</button>
                </div>
                <blockquote>「{cite.quote}」</blockquote>
                {cite.dating && <div className="muted">该资料说法：{formatDating(cite.dating)}</div>}
              </div>
            );
          })}
        {event.sourceIds
          .filter((id) => !shape.state.sources.some((s) => s.id === id && s.citations.some((c) => c.eventId === eventId)))
          .map((id) => (
            <div key={id} className="muted">关联资料：{source(id)?.title ?? id}</div>
          ))}
      </section>

      <section className="detail-block">
        <h4>相关先后关系</h4>
        {shape.state.relations
          .filter((r) => r.before === eventId || r.after === eventId)
          .map((r) => {
            const otherId = r.before === eventId ? r.after : r.before;
            const other = shape.state.events.find((e) => e.id === otherId);
            return (
              <div key={r.id} className="relation-row">
                {r.before === eventId ? `本事件 早于 ${other?.title}` : `${other?.title} 早于 本事件`}
                {r.note && <small className="muted">（{r.note}）</small>}
                <button className="btn-link danger" onClick={() => dispatch({ type: 'deleteRelation', relationId: r.id })}>
                  删除
                </button>
              </div>
            );
          })}
      </section>

      <div className="field-row">
        <button className="btn" onClick={() => setEditing((v) => !v)}>{editing ? '收起编辑' : '编辑纪年'}</button>
        <button
          className="btn btn-danger"
          onClick={() => {
            if (confirm(`删除事件「${event.title}」？相关关系与引用会一并移除。`)) {
              dispatch({ type: 'deleteEvent', eventId });
              onClose();
            }
          }}
        >
          删除事件
        </button>
      </div>

      {editing && <EventDatingForm event={event} onDone={() => setEditing(false)} />}
    </div>
  );
}

/** 新建/编辑事件纪年的表单：三种写法分开录入，缺少年/月/日即保留对应精度 */
export function EventDatingForm({ event, onDone }: { event?: ChronicleEvent; onDone?: () => void }) {
  const { shape, dispatch } = useStore();
  const [kind, setKind] = useState<Dating['kind']>(event?.dating.kind ?? 'range');
  const [title, setTitle] = useState(event?.title ?? '');
  const [people, setPeople] = useState(event?.people.join('、') ?? '');
  const [y1, setY1] = useState(event && event.dating.kind !== 'order' ? String(extractYear(event.dating, 'start')) : '');
  const [m1, setM1] = useState(event && event.dating.kind === 'exact' ? String(event.dating.date.month ?? '') : '');
  const [d1, setD1] = useState(event && event.dating.kind === 'exact' ? String(event.dating.date.day ?? '') : '');
  const [y2, setY2] = useState(event && event.dating.kind === 'range' ? String(event.dating.end.year) : '');
  const [m2, setM2] = useState(event && event.dating.kind === 'range' ? String(event.dating.end.month ?? '') : '');
  const [d2, setD2] = useState(event && event.dating.kind === 'range' ? String(event.dating.end.day ?? '') : '');
  const [note, setNote] = useState(event?.dating.kind === 'order' ? event.dating.note ?? '' : event?.note ?? '');
  const [error, setError] = useState('');

  const submit = () => {
    if (!title.trim()) {
      setError('请填写事件标题');
      return;
    }
    let dating: Dating;
    if (kind === 'order') {
      dating = { kind: 'order', note: note.trim() || undefined };
    } else if (kind === 'exact') {
      const p = parsePartialInput(y1, m1, d1);
      if (!p) return setError('日期无效（年必填，月 1-12，日需与年月匹配）');
      dating = { kind: 'exact', date: p };
    } else {
      const s = parsePartialInput(y1, m1, d1);
      const e = parsePartialInput(y2, m2, d2);
      if (!s || !e) return setError('范围两端日期无效');
      dating = { kind: 'range', start: s, end: e };
    }

    if (event) {
      dispatch({ type: 'updateEvent', eventId: event.id, patch: { title: title.trim(), people: splitPeople(people), note: note.trim() || undefined }, dating });
    } else {
      const fresh: ChronicleEvent = {
        id: newId('e'),
        title: title.trim(),
        people: splitPeople(people),
        confirmed: false,
        dating,
        sourceIds: [],
        note: note.trim() || undefined,
      };
      dispatch({ type: 'addEvent', event: fresh });
    }
    setError('');
    onDone?.();
  };

  return (
    <div className="form">
      <label>标题<input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="如：迁居南城" /></label>
      <label>人物（顿号分隔）<input value={people} onChange={(e) => setPeople(e.target.value)} placeholder="陈秀兰、林文昭" /></label>

      <div className="seg">
        {(['exact', 'range', 'order'] as const).map((k) => (
          <button key={k} className={`seg-btn ${kind === k ? 'active' : ''}`} onClick={() => setKind(k)}>
            {k === 'exact' ? '确知具体日' : k === 'range' ? '可能范围' : '仅知先后'}
          </button>
        ))}
      </div>

      {kind !== 'order' && (
        <div className="date-inputs">
          <div className="date-col">
            <span>{kind === 'exact' ? '日期' : '最早可能'}</span>
            <DateTriple y={y1} m={m1} d={d1} onY={setY1} onM={setM1} onD={setD1} />
          </div>
          {kind === 'range' && (
            <div className="date-col">
              <span>最晚可能</span>
              <DateTriple y={y2} m={m2} d={d2} onY={setY2} onM={setM2} onD={setD2} />
            </div>
          )}
          <div className="hint">留空月份/日期即保留"年"或"年月"精度，不会补成 1 号。</div>
        </div>
      )}
      {kind === 'order' && (
        <label>备注（无日期锚点）<input value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：搬家之后" /></label>
      )}
      {error && <div className="danger">{error}</div>}
      <button className="btn btn-primary" onClick={submit}>{event ? '保存修改' : '新建事件'}</button>
      {!event && shape.state.events.length === 0 && null}
    </div>
  );
}

function DateTriple(props: {
  y: string; m: string; d: string;
  onY: (v: string) => void; onM: (v: string) => void; onD: (v: string) => void;
}) {
  return (
    <div className="date-triple">
      <input placeholder="年" value={props.y} onChange={(e) => props.onY(e.target.value)} inputMode="numeric" />
      <input placeholder="月" value={props.m} onChange={(e) => props.onM(e.target.value)} inputMode="numeric" />
      <input placeholder="日" value={props.d} onChange={(e) => props.onD(e.target.value)} inputMode="numeric" />
    </div>
  );
}

function extractYear(dating: Dating, _which: 'start'): number | undefined {
  if (dating.kind === 'exact') return dating.date.year;
  if (dating.kind === 'range') return dating.start.year;
  return undefined;
}

function splitPeople(s: string): string[] {
  return s.split(/[、,，]/).map((x) => x.trim()).filter(Boolean);
}
