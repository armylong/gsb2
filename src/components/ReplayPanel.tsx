import { useMemo, useState } from 'react';
import type { AcceptanceStep, RunRecord } from '../core/types';
import { KEY_ACTION_LABELS } from '../core/types';

interface Props {
  steps: AcceptanceStep[];
  runs: RunRecord[];
  onReplayState: (runId: string, stepIndex: number) => void;
}

/** 把一条运行记录展平为焦点轨迹：初始态 + 每步动作后一帧 */
export function ReplayPanel({ steps, runs, onReplayState }: Props) {
  const [runId, setRunId] = useState<string>('');
  const run = runs.find((r) => r.id === runId) ?? runs[0];

  const trail = useMemo(() => {
    if (!run) return [];
    return run.stepRecords.map((record, i) => ({
      index: i,
      title: steps[i]?.title ?? run.stepTitles[i],
      action: record.action,
      focus: record.after.focusControlId,
      region: record.after.regionLabel,
      matches: record.matchesExpectation,
    }));
  }, [run, steps]);

  if (runs.length === 0) {
    return (
      <div className="panel">
        <section className="card">
          <h2>⑥ 焦点顺序回放</h2>
          <p className="hint">运行一次验收后，即可在此回看焦点轨迹。</p>
        </section>
      </div>
    );
  }

  return (
    <div className="panel">
      <section className="card">
        <h2>⑥ 焦点顺序回放</h2>
        <p className="hint">
          按步骤顺序回放焦点落到的控件与分区，点击任意节点可把练习页重建到当时的界面状态，方便交接给页面开发同学复现。
        </p>
        <label className="form-row">
          <span>选择运行记录</span>
          <select value={run?.id ?? ''} onChange={(e) => setRunId(e.target.value)}>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {new Date(r.startedAt).toLocaleString()} · {r.label}
                {r.passed ? '（通过）' : '（偏离）'}
              </option>
            ))}
          </select>
        </label>

        <ol className="trail" data-testid="focus-trail">
          {trail.map((node) => (
            <li key={node.index} className={`trail__node ${node.matches ? '' : 'trail__node--fail'}`}>
              <button
                type="button"
                className="trail__button"
                onClick={() => run && onReplayState(run.id, node.index)}
              >
                <span className="step-item__index">{node.index + 1}</span>
                <span className="keycap">{KEY_ACTION_LABELS[node.action].split('（')[0]}</span>
                <span className="trail__title">{node.title}</span>
                <code>{node.focus ?? 'body（无焦点）'}</code>
                <span className="muted">{node.region ? `@ ${node.region}` : '@ 无分区'}</span>
                <span className={`badge ${node.matches ? 'badge--ok' : 'badge--danger'}`}>
                  {node.matches ? '一致' : '偏离'}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
