import { useMemo, useState } from 'react';
import type { LabController } from '../hooks/useLab.js';
import { LAYOUTS, getLayout } from '../engine/layouts.js';
import { buildReplay, describeEvent, describePending } from '../engine/replay.js';
import type { Recording } from '../engine/replay.js';
import type { LabState, ReplayEvent } from '../engine/types.js';
import { docSelection } from '../engine/text.js';

interface SavedRecording extends Recording {
  eventCount: number;
}

function stateSummary(s: LabState, layoutId: string) {
  const { start, end } = docSelection(s.doc);
  return {
    text: s.doc.text,
    cursor: s.doc.anchor === s.doc.focus ? `${start}` : `${start}–${end}（选区）`,
    pending: describePending(s.pending, layoutId),
  };
}

function ReplayView({ events, layoutId }: { events: ReplayEvent[]; layoutId: string }) {
  const replay = useMemo(() => buildReplay(events, layoutId), [events, layoutId]);
  const [stepIdx, setStepIdx] = useState(0);
  const step = replay.steps[stepIdx];
  const layout = getLayout(layoutId);

  if (replay.steps.length === 0) {
    return <div className="replay-empty">这段录音还没有可回放的按键。</div>;
  }

  const before = stateSummary(step.before, layoutId);
  const after = stateSummary(step.after, layoutId);

  return (
    <div className="replay-view">
      <div className="replay-head">
        <span className="replay-layout-name">{layout.name}</span>
        <span>
          第 {stepIdx + 1} / {replay.steps.length} 步 ·{' '}
          {describeEvent(step.event, layoutId)}
        </span>
      </div>

      <input
        className="replay-slider"
        type="range"
        min={0}
        max={replay.steps.length - 1}
        value={stepIdx}
        onChange={(e) => setStepIdx(Number(e.target.value))}
      />
      <div className="replay-nav">
        <button type="button" className="btn-small" onClick={() => setStepIdx(0)}>
          ⏮ 开头
        </button>
        <button
          type="button"
          className="btn-small"
          disabled={stepIdx === 0}
          onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
        >
          ◀ 上一步
        </button>
        <button
          type="button"
          className="btn-small"
          disabled={stepIdx === replay.steps.length - 1}
          onClick={() => setStepIdx((i) => Math.min(replay.steps.length - 1, i + 1))}
        >
          下一步 ▶
        </button>
        <button
          type="button"
          className="btn-small"
          onClick={() => setStepIdx(replay.steps.length - 1)}
        >
          结尾 ⏭
        </button>
      </div>

      <div className={`replay-message replay-msg-${step.after.notice?.type ?? 'none'}`}>
        {step.message}
      </div>

      <div className="replay-grid">
        <div className="replay-cell">
          <h4>这一步之前</h4>
          <dl>
            <dt>文字</dt>
            <dd><code>{before.text === '' ? '∅' : before.text}</code></dd>
            <dt>光标/选区（码点）</dt>
            <dd>{before.cursor}</dd>
            <dt>等待中的键</dt>
            <dd>{before.pending}</dd>
          </dl>
        </div>
        <div className="replay-cell replay-cell-after">
          <h4>这一步之后</h4>
          <dl>
            <dt>文字</dt>
            <dd><code>{after.text === '' ? '∅' : after.text}</code></dd>
            <dt>光标/选区（码点）</dt>
            <dd>{after.cursor}</dd>
            <dt>等待中的键</dt>
            <dd>{after.pending}</dd>
          </dl>
        </div>
      </div>

      <details className="replay-all">
        <summary>展开全部 {replay.steps.length} 步</summary>
        <ol className="replay-step-list">
          {replay.steps.map((s, i) => (
            <li
              key={i}
              className={i === stepIdx ? 'replay-step-on' : ''}
              onClick={() => setStepIdx(i)}
            >
              <span className="log-index">#{i + 1}</span>
              <span>{describeEvent(s.event, layoutId)}</span>
              <span className="replay-step-text">→ {s.after.doc.text || '∅'}</span>
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

export function ReplayPanel({ lab }: { lab: LabController }) {
  const { replayEvents, state } = lab;
  const [recordings, setRecordings] = useState<SavedRecording[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [name, setName] = useState('');

  const save = () => {
    if (replayEvents.length === 0) return;
    const rec: SavedRecording = {
      id: `rec-${Date.now()}`,
      name: name.trim() || `试打 ${recordings.length + 1}`,
      createdAt: Date.now(),
      sourceLayoutId: state.layoutId,
      events: replayEvents,
      eventCount: replayEvents.length,
    };
    setRecordings((prev) => [rec, ...prev]);
    setOpenId(rec.id);
    setName('');
  };

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>试打另存与跨布局回放</h2>
      </div>
      <div className="save-row">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="给这次试打起个名（可留空）"
          className="save-input"
        />
        <button
          type="button"
          className="btn-primary"
          disabled={replayEvents.length === 0}
          onClick={save}
        >
          另存为按键顺序（{replayEvents.length} 个键）
        </button>
      </div>
      <p className="save-hint">
        录音只存实体键 code 和换挡状态，不存字符结果——所以同一段录音在两套布局里回放会得到不同文字。
      </p>

      {recordings.length === 0 && (
        <div className="log-empty">还没有存档。先在练习框打一串组合，再点“另存”。</div>
      )}

      {recordings.map((rec) => (
        <div className="recording" key={rec.id}>
          <div className="recording-head">
            <button
              type="button"
              className="recording-title"
              onClick={() => setOpenId(openId === rec.id ? null : rec.id)}
            >
              {openId === rec.id ? '▾' : '▸'} {rec.name}
              <span className="recording-meta">
                {rec.eventCount} 键 · 录于 {getLayout(rec.sourceLayoutId).name}
              </span>
            </button>
            <button
              type="button"
              className="btn-small btn-danger-text"
              onClick={() => {
                setRecordings((prev) => prev.filter((r) => r.id !== rec.id));
                if (openId === rec.id) setOpenId(null);
              }}
            >
              删除
            </button>
          </div>
          {openId === rec.id && (
            <div className="recording-body">
              {LAYOUTS.map((layout) => (
                <ReplayView key={`${rec.id}-${layout.id}`} events={rec.events} layoutId={layout.id} />
              ))}
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
