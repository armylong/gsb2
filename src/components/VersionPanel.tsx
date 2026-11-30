import { useMemo } from 'react';
import type { FormDefinition, FieldValue } from '../engine/types';
import { evaluateForm, sectionGate, describeCondition } from '../engine/validation';
import type { VersionRuntime } from '../state/scenario';
import { FieldInput } from './FieldInput';

interface Props {
  form: FormDefinition;
  runtime: VersionRuntime;
  /** 分段返回后再编辑的回调；不传则该面板只读 */
  onEditRuntime?: (fieldId: string, value: FieldValue) => void;
  onGotoSection?: (section: number) => void;
  onClearEvents?: () => void;
  inapplicable: string[];
  side: 'v1' | 'v2';
}

export function VersionPanel({
  form,
  runtime,
  onEditRuntime,
  onGotoSection,
  onClearEvents,
  inapplicable,
  side,
}: Props) {
  const evaluation = useMemo(() => evaluateForm(form, runtime.values), [form, runtime.values]);
  const gates = useMemo(
    () => form.sections.map((s) => sectionGate(form, runtime.values, s.index)),
    [form, runtime.values],
  );
  const currentGate = gates.find((g) => g.section === runtime.section);
  const fieldsInSection = form.fields.filter((f) => f.section === runtime.section);
  const hiddenFields = form.fields.filter((f) => !evaluation.visible[f.id]);

  return (
    <div className={`panel version-${side}`} data-testid={`panel-${form.versionId}`}>
      <div className="version-title">
        <h2 style={{ margin: 0 }}>{form.versionLabel}</h2>
        <span className="badge">{form.versionId}</span>
      </div>

      {inapplicable.length > 0 && (
        <div className="inapplicable-banner" data-testid={`inapplicable-${form.versionId}`}>
          草稿升级：以下字段在本版已不适用，样例值保留但不参与校验：
          {inapplicable.map((id) => (
            <code key={id} className="stored-value" style={{ marginLeft: 6 }}>
              {id}
            </code>
          ))}
        </div>
      )}

      <div className="section-nav">
        {form.sections.map((s) => {
          const gate = gates.find((g) => g.section === s.index)!;
          return (
            <button
              key={s.index}
              className={`section-pill ${runtime.section === s.index ? 'current' : ''}`}
              data-testid={`nav-${form.versionId}-sec${s.index}`}
              disabled={!onGotoSection}
              onClick={() => onGotoSection?.(s.index)}
              title={gate.canProceed ? '本段可通过' : '本段有拦截'}
            >
              {s.title}
              <span style={{ marginLeft: 6 }}>{gate.canProceed ? '✅' : '⛔'}</span>
            </button>
          );
        })}
        <span className="gate-status" data-testid={`gate-${form.versionId}`}>
          {currentGate?.canProceed ? (
            <span className="tag tag-ok">本段可进入下一段</span>
          ) : (
            <span className="tag tag-bad">
              被拦 {currentGate?.blocking.length ?? 0} 项
            </span>
          )}
        </span>
      </div>

      {fieldsInSection.map((field) => {
        const visible = evaluation.visible[field.id];
        const violations = evaluation.violationsByField[field.id] ?? [];
        return (
          <div
            key={field.id}
            className={`field-row ${violations.length ? 'invalid' : ''} ${visible ? '' : 'hidden-field'}`}
            data-testid={`row-${form.versionId}-${field.id}`}
            data-visible={visible}
          >
            <div className="field-head">
              <span className="field-label">
                {field.label}
                {!visible && <span className="tag tag-muted" style={{ marginLeft: 6 }}>已隐藏</span>}
              </span>
              <span className="field-id">{field.id}</span>
            </div>

            {visible ? (
              <>
                <FieldInput
                  field={field}
                  value={runtime.values[field.id] ?? field.defaultValue}
                  readOnly={!onEditRuntime}
                  onChange={(v) => onEditRuntime?.(field.id, v)}
                  testIdPrefix={`rt-${form.versionId}`}
                />
                {violations.length > 0 && (
                  <ul className="violation-list" data-testid={`violations-${form.versionId}-${field.id}`}>
                    {violations.map((v, i) => (
                      <li key={i}>
                        {v.message} <span className="rule-ref">（规则：{v.ruleRef}）</span>
                      </li>
                    ))}
                  </ul>
                )}
                {violations.length === 0 && (
                  <span className="tag tag-ok" style={{ marginTop: 4 }}>
                    通过
                  </span>
                )}
              </>
            ) : (
              <div className="field-help">
                隐藏原因：{evaluation.hiddenReasonByField[field.id] ?? '—'}
                {field.visibleWhen && (
                  <span className="rule-ref">
                    {' '}
                    （条件：{describeCondition(field.visibleWhen, form)}）
                  </span>
                )}
              </div>
            )}
            {field.helpText && <div className="field-help">{field.helpText}</div>}
          </div>
        );
      })}

      <div className="hidden-values" data-testid={`hidden-values-${form.versionId}`}>
        <h3>当前隐藏字段及其存储值（检查保留 / 清空）</h3>
        {hiddenFields.length === 0 && <div className="field-help">无隐藏字段</div>}
        {hiddenFields.map((f) => (
          <div key={f.id} style={{ marginBottom: 4 }} data-testid={`stored-${form.versionId}-${f.id}`}>
            <span className="field-label">{f.label}</span>
            <span className="tag tag-muted">{f.hiddenValuePolicy === 'clear' ? '隐藏即清空' : '隐藏保留'}</span>
            <span className="stored-value">
              {formatValue(runtime.values[f.id] ?? f.defaultValue)}
            </span>
          </div>
        ))}
      </div>

      <div className="event-log" data-testid={`events-${form.versionId}`}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>联动生命周期流水</strong>
          {onClearEvents && (
            <button className="ghost-danger" onClick={onClearEvents} data-testid={`clear-events-${form.versionId}`}>
              清空流水
            </button>
          )}
        </div>
        {runtime.events.length === 0 && <div>暂无事件</div>}
        {runtime.events.map((ev, i) => (
          <div key={i} className={ev.action === 'cleared' ? 'ev-cleared' : 'ev-kept'}>
            {ev.action === 'cleared' ? '🧹 已清空' : '📦 已保留'} 字段 {ev.fieldId}
            （策略 {ev.policy}，旧值 {formatValue(ev.previousValue)}）
          </div>
        ))}
      </div>
    </div>
  );
}

function formatValue(v: FieldValue): string {
  if (v === null || v === '') return '（空）';
  if (Array.isArray(v)) return v.length ? `[${v.join(', ')}]` : '[]';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}
