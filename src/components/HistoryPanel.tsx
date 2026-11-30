import { useMemo, useState } from 'react';
import type { RunRecord } from '../core/types';
import { OUTCOME_LABELS } from '../core/types';
import { alignRuns } from '../core/runner';
import { downloadJson } from '../core/storage';

interface Props {
  runs: RunRecord[];
  onDelete: (runId: string) => void;
}

export function HistoryPanel({ runs, onDelete }: Props) {
  const [selected, setSelected] = useState<[string | null, string | null]>([null, null]);

  const picked = useMemo<[RunRecord | undefined, RunRecord | undefined]>(() => {
    const a = runs.find((r) => r.id === selected[0]);
    const b = runs.find((r) => r.id === selected[1]);
    return [a, b];
  }, [runs, selected]);

  const alignment = useMemo(
    () => (picked[0] && picked[1] ? alignRuns(picked[0], picked[1]) : null),
    [picked],
  );

  const togglePick = (id: string, slot: 0 | 1) => {
    setSelected((prev) => {
      const next: [string | null, string | null] = [...prev];
      next[slot] = next[slot] === id ? null : id;
      return next;
    });
  };

  const exportRun = (run: RunRecord) => {
    downloadJson(`${run.configId}-${run.id}.json`, { kind: 'acceptance-run', run });
  };

  return (
    <div className="panel">
      <section className="card">
        <h2>⑤ 运行历史与结果对齐</h2>
        <p className="hint">
          记录按练习页分别持久化，增删步骤或切换练习页都不会清空。勾选两条同步骤版本的记录即可逐行对齐，第一处分歧会高亮标出。
        </p>
        {runs.length === 0 && <p className="hint">暂无运行记录。</p>}
        <table className="history-table">
          <thead>
            <tr>
              <th>对比 A</th>
              <th>对比 B</th>
              <th>标签</th>
              <th>结果</th>
              <th>首次偏离</th>
              <th>步骤版本</th>
              <th>时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((run) => (
              <tr key={run.id} className={run.passed ? '' : 'row--fail'}>
                <td>
                  <input
                    type="checkbox"
                    aria-label="选为对比 A"
                    checked={selected[0] === run.id}
                    onChange={() => togglePick(run.id, 0)}
                  />
                </td>
                <td>
                  <input
                    type="checkbox"
                    aria-label="选为对比 B"
                    checked={selected[1] === run.id}
                    onChange={() => togglePick(run.id, 1)}
                  />
                </td>
                <td>{run.label}</td>
                <td>
                  <span className={`badge ${run.passed ? 'badge--ok' : 'badge--danger'}`}>
                    {run.passed ? '通过' : '偏离'}
                  </span>
                </td>
                <td>{run.firstDeviationIndex === null ? '—' : `第 ${run.firstDeviationIndex + 1} 步`}</td>
                <td>
                  <code>{run.stepsHash}</code>
                </td>
                <td>{new Date(run.startedAt).toLocaleString()}</td>
                <td>
                  <button type="button" className="btn btn--mini" onClick={() => exportRun(run)}>
                    导出 JSON
                  </button>
                  <button
                    type="button"
                    className="btn btn--mini btn--danger"
                    onClick={() => onDelete(run.id)}
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {alignment && (
        <section className="card" data-testid="alignment">
          <h2>对齐结果</h2>
          {!alignment.comparable ? (
            <div className="note note--error">{alignment.reason}</div>
          ) : (
            <>
              <div className="note">
                {alignment.firstDivergenceIndex === null
                  ? '两次运行逐行完全一致，没有分歧。'
                  : `第一处分歧出现在第 ${alignment.firstDivergenceIndex + 1} 步「${
                      alignment.diffs[alignment.firstDivergenceIndex].title
                    }」，已在下表高亮。`}
              </div>
              <table className="diff-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>步骤</th>
                    <th>A 结果</th>
                    <th>B 结果</th>
                    <th>分歧明细</th>
                  </tr>
                </thead>
                <tbody>
                  {alignment.diffs.map((diff) => (
                    <tr
                      key={diff.index}
                      className={diff.same ? '' : 'row--fail'}
                      data-first-divergence={alignment.firstDivergenceIndex === diff.index}
                    >
                      <td>{diff.index + 1}</td>
                      <td>{diff.title}</td>
                      <td>
                        {diff.a && (
                          <>
                            <code>{diff.a.after.focusControlId ?? 'body'}</code>
                            <span className="badge badge--muted">
                              {OUTCOME_LABELS[diff.a.outcome]}
                            </span>
                          </>
                        )}
                      </td>
                      <td>
                        {diff.b && (
                          <>
                            <code>{diff.b.after.focusControlId ?? 'body'}</code>
                            <span className="badge badge--muted">
                              {OUTCOME_LABELS[diff.b.outcome]}
                            </span>
                          </>
                        )}
                      </td>
                      <td>{diff.same ? <span className="muted">一致</span> : diff.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      )}
    </div>
  );
}
