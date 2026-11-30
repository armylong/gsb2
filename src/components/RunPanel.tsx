import { useState } from 'react';
import type { AcceptanceStep, RunRecord, StepRecord } from '../core/types';
import { KEY_ACTION_LABELS, OUTCOME_LABELS } from '../core/types';
import { useRuntime } from '../state/RuntimeContext';

interface Props {
  steps: AcceptanceStep[];
  latestRun: RunRecord | null;
  onRun: (label?: string) => void;
  onReplayState: (stepIndex: number) => void;
}

const OUTCOME_CLASS: Record<StepRecord['outcome'], string> = {
  ok: 'badge--ok',
  'no-effect': 'badge--muted',
  'region-moved': 'badge--info',
  'hidden-skipped': 'badge--warn',
  'focus-lost': 'badge--danger',
};

function SnapshotLine({ label, record, field }: { label: string; record: StepRecord; field: 'before' | 'after' }) {
  const s = record[field];
  return (
    <div className="snap">
      <span className="snap__label">{label}</span>
      <code>{s.focusControlId ?? 'body（无焦点）'}</code>
      <span className="muted">{s.regionLabel ? `@ ${s.regionLabel}` : '@ 无分区'}</span>
    </div>
  );
}

export function RunPanel({ steps, latestRun, onRun, onReplayState }: Props) {
  const runtime = useRuntime();
  const [running, setRunning] = useState(false);

  const execute = () => {
    if (steps.length === 0) return;
    setRunning(true);
    onRun();
    setRunning(false);
  };

  return (
    <div className="panel">
      <section className="card">
        <h2>③ 执行与首次偏离</h2>
        <p className="hint">
          每一步记录动作前后的焦点、所在分区与当时可操作区域；出现第一处偏离即定位当时的界面状态，后续步骤继续执行留痕。
        </p>
        <div className="button-row">
          <button type="button" className="btn btn--primary" onClick={execute} disabled={steps.length === 0 || running}>
            运行整套验收（{steps.length} 步）
          </button>
          <button type="button" className="btn" onClick={() => runtime.reset()}>
            重置练习页状态
          </button>
        </div>
        {latestRun && (
          <div className={`run-banner ${latestRun.passed ? 'run-banner--ok' : 'run-banner--fail'}`}>
            {latestRun.passed ? (
              <span>✓ 全部 {latestRun.stepRecords.length} 步通过</span>
            ) : (
              <span>
                ✗ 首次偏离：第 {latestRun.firstDeviationIndex! + 1} 步「
                {latestRun.stepTitles[latestRun.firstDeviationIndex!]}」
              </span>
            )}
            <span className="muted">
              运行时间 {new Date(latestRun.startedAt).toLocaleString()} · 步骤版本 {latestRun.stepsHash}
            </span>
          </div>
        )}
      </section>

      {latestRun && (
        <section className="card">
          <h2>④ 逐步骤记录与回放</h2>
          <ol className="record-list">
            {latestRun.stepRecords.map((record) => {
              const step = steps[record.index];
              const isFirstDeviation = latestRun.firstDeviationIndex === record.index;
              return (
                <li
                  key={record.stepId}
                  className={`record-item ${record.matchesExpectation ? '' : 'record-item--fail'} ${
                    isFirstDeviation ? 'record-item--first' : ''
                  }`}
                >
                  <div className="record-item__head">
                    <span className="step-item__index">{record.index + 1}</span>
                    <span className="step-item__title">{step?.title ?? record.stepId}</span>
                    <span className={`badge ${OUTCOME_CLASS[record.outcome]}`}>
                      {OUTCOME_LABELS[record.outcome]}
                    </span>
                    <span className={`badge ${record.matchesExpectation ? 'badge--ok' : 'badge--danger'}`}>
                      {record.matchesExpectation ? '与预期一致' : '与预期不符'}
                    </span>
                    {isFirstDeviation && <span className="badge badge--danger badge--ring">首次偏离</span>}
                  </div>
                  <div className="record-item__flow">
                    <span className="keycap">{KEY_ACTION_LABELS[record.action].split('（')[0]}</span>
                  </div>
                  <SnapshotLine label="动作前" record={record} field="before" />
                  <SnapshotLine label="动作后" record={record} field="after" />
                  <div className="snap">
                    <span className="snap__label">可操作区域</span>
                    <span className="region-chips">
                      {record.after.availableRegions.map((r) => (
                        <span key={r.id} className="chip">
                          {r.label}
                        </span>
                      ))}
                    </span>
                  </div>
                  {record.skippedControlIds.length > 0 && (
                    <div className="snap">
                      <span className="snap__label">被跳过控件</span>
                      {record.skippedControlIds.map((id) => (
                        <code key={id} className="code--warn">
                          {id}
                        </code>
                      ))}
                    </div>
                  )}
                  {record.fallbackNote && (
                    <div className="note note--rule">
                      <strong>焦点归还规则：</strong>
                      {record.fallbackNote}
                    </div>
                  )}
                  {record.deviation && <div className="note note--error">{record.deviation}</div>}
                  <div className="button-row">
                    <button
                      type="button"
                      className="btn btn--mini"
                      onClick={() => onReplayState(record.index)}
                    >
                      回放该步后的界面状态
                    </button>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
