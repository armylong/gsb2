import { useMemo, useState } from 'react';
import type { FormDefinition } from '../engine/types';
import { alignFields, ruleToText, FIELD_CHANGE_LABEL } from '../engine/diff';

const CHANGE_LABEL = FIELD_CHANGE_LABEL;

export function RuleDiffPanel({ v1, v2 }: { v1: FormDefinition; v2: FormDefinition }) {
  const diffs = useMemo(() => alignFields(v1, v2), [v1, v2]);
  const [open, setOpen] = useState(false);
  const changed = diffs.filter((d) => d.changes.length > 0);

  return (
    <div className="panel" data-testid="rule-diff-panel">
      <h2 className={`collapsible-head ${open ? 'open' : ''}`} onClick={() => setOpen((x) => !x)}>
        两版定义对齐（{changed.length} 个字段有变化，按稳定 id 对齐，改名仍对应）
      </h2>
      {open && (
        <table className="diff-table" data-testid="diff-table">
          <thead>
            <tr>
              <th>稳定 id</th>
              <th>v1 名称 / 规则</th>
              <th>v2 名称 / 规则</th>
              <th>差异</th>
            </tr>
          </thead>
          <tbody>
            {diffs.map((d) => (
              <tr key={d.id} className={d.changes.length ? 'row-changed' : ''} data-testid={`diff-row-${d.id}`}>
                <td>
                  <code>{d.id}</code>
                </td>
                <td>
                  {d.v1Field ? (
                    <>
                      <div>{d.v1Field.label}</div>
                      <div className="rule-text">{ruleToText(d.v1Field)}</div>
                      <div className="rule-text">
                        隐藏策略：{d.v1Field.hiddenValuePolicy ?? 'keep'}
                      </div>
                    </>
                  ) : (
                    <span className="tag tag-warn">不存在</span>
                  )}
                </td>
                <td>
                  {d.v2Field ? (
                    <>
                      <div>{d.v2Field.label}</div>
                      <div className="rule-text">{ruleToText(d.v2Field)}</div>
                      <div className="rule-text">
                        隐藏策略：{d.v2Field.hiddenValuePolicy ?? 'keep'}
                      </div>
                    </>
                  ) : (
                    <span className="tag tag-warn">不存在</span>
                  )}
                </td>
                <td>
                  {d.changes.length === 0 ? (
                    <span className="tag tag-ok">一致</span>
                  ) : (
                    <div className="pill-row">
                      {d.changes.map((c) => (
                        <span key={c} className="tag tag-warn">
                          {CHANGE_LABEL[c]}
                        </span>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
