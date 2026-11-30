import { useMemo } from 'react';
import type { FieldValue, FormDefinition } from '../engine/types';
import { findConflicts, FIELD_CHANGE_LABEL } from '../engine/diff';

interface Props {
  v1: FormDefinition;
  v2: FormDefinition;
  values: Record<string, FieldValue>;
}

/** 两版结果冲突定位：一版通过一版被拦的字段，回指触发它的规则差异 */
export function ConflictPanel({ v1, v2, values }: Props) {
  const conflicts = useMemo(() => findConflicts(v1, v2, values), [v1, v2, values]);

  return (
    <div className="panel" data-testid="conflict-panel">
      <h2>两版结果冲突与拦截定位</h2>
      {conflicts.length === 0 && (
        <p className="field-help">当前输入下两版结论一致（都通过或都未通过），没有单边冲突。</p>
      )}
      {conflicts.map((c) => {
        const v1Pass = c.v1Violations.length === 0;
        return (
          <div className="conflict-card is-conflict" key={c.fieldId} data-testid={`conflict-${c.fieldId}`}>
            <div>
              <strong>{c.label}</strong>
              <span className="field-id" style={{ marginLeft: 8 }}>
                {c.fieldId}
              </span>
              <span className={`tag ${v1Pass ? 'tag-ok' : 'tag-bad'}`} style={{ marginLeft: 8 }}>
                v1 {v1Pass ? '通过' : '拦截'}
              </span>
              <span className={`tag ${!v1Pass ? 'tag-ok' : 'tag-bad'}`}>
                v2 {!v1Pass ? '通过' : '拦截'}
              </span>
            </div>
            <div className="conflict-grid">
              <div className="conflict-side">
                <h4>v1 结果</h4>
                {c.v1Violations.length === 0 ? (
                  <span className="tag tag-ok">无拦截，可继续</span>
                ) : (
                  c.v1Violations.map((v, i) => (
                    <div key={i} className="tag tag-bad" style={{ display: 'block', marginBottom: 4 }}>
                      {v.message}
                      <div className="rule-text">规则：{v.ruleRef}</div>
                    </div>
                  ))
                )}
              </div>
              <div className="conflict-side">
                <h4>v2 结果</h4>
                {c.v2Violations.length === 0 ? (
                  <span className="tag tag-ok">无拦截，可继续</span>
                ) : (
                  c.v2Violations.map((v, i) => (
                    <div key={i} className="tag tag-bad" style={{ display: 'block', marginBottom: 4 }}>
                      {v.message}
                      <div className="rule-text">规则：{v.ruleRef}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
            {c.diff && c.diff.changes.length > 0 && (
              <div className="field-help" style={{ marginTop: 6 }} data-testid={`conflict-ref-${c.fieldId}`}>
                回指定义差异：{c.diff.changes.map((ch) => FIELD_CHANGE_LABEL[ch]).join('、')}
                {c.diff.ruleTextV1 !== c.diff.ruleTextV2 && (
                  <>
                    {' '}— 规则 v1「{c.diff.ruleTextV1}」→ v2「{c.diff.ruleTextV2}」
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
