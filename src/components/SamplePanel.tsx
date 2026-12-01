import { useRef, useState } from 'react';
import type { PendingField, SampleField, SamplePreset, SampleValues } from '../types';
import { FIELD_HINTS, FIELD_LABELS } from '../lib/labels';
import { IMPORT_EXAMPLES, parseAndValidate, type FieldCheck } from '../lib/import';
import { SAMPLE_PRESETS } from '../data/messages';

interface UpdateResult {
  accepted: Partial<SampleValues>;
  pending: PendingField[];
  checks: FieldCheck[];
  label: string;
  ignoredKeys: string[];
}

interface Props {
  values: SampleValues;
  countText: string;
  activePresetId: string | null;
  pending: PendingField[];
  lastChecks: FieldCheck[];
  lastLabel: string | null;
  ignoredKeys: string[];
  onChange: (field: SampleField, raw: string) => void;
  onPreset: (preset: SamplePreset) => void;
  onImport: (result: UpdateResult) => void;
  onPendingDiscard: (field: SampleField) => void;
}

const FIELDS: SampleField[] = ['name', 'count', 'address'];

export function SamplePanel({
  values,
  countText,
  activePresetId,
  pending,
  lastChecks,
  lastLabel,
  ignoredKeys,
  onChange,
  onPreset,
  onImport,
  onPendingDiscard,
}: Props) {
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const handleImport = () => {
    const result = parseAndValidate(importText);
    if (result.fatal) {
      setImportError(result.fatal);
      return;
    }
    setImportError(null);
    onImport({
      accepted: result.accepted,
      pending: result.pending,
      checks: result.checks,
      label: result.label,
      ignoredKeys: result.ignoredKeys,
    });
  };

  const loadExample = (payload: string) => {
    setImportText(payload);
    setImportError(null);
    textareaRef.current?.focus();
  };

  const checkByField = new Map(lastChecks.map((check) => [check.field, check]));

  return (
    <section className="sample-panel" aria-label="样例输入">
      <header className="section-head">
        <h2>样例</h2>
        <p className="muted">姓名、数量、补充地址。地址可以为空；空值在预览里用缺省文本并标注原因。</p>
      </header>

      <div className="preset-row" role="group" aria-label="预设样例">
        {SAMPLE_PRESETS.map((preset) => (
          <button
            type="button"
            key={preset.id}
            className={`preset${activePresetId === preset.id ? ' is-active' : ''}`}
            onClick={() => onPreset(preset)}
            title={preset.note}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="fields">
        {FIELDS.map((field) => {
          const pendingField = pending.find((entry) => entry.field === field);
          const check = checkByField.get(field);
          const rawValue =
            field === 'count' ? countText : field === 'name' ? values.name : values.address;
          const displayValue = pendingField
            ? typeof pendingField.raw === 'string'
              ? pendingField.raw
              : pendingField.raw === undefined || pendingField.raw === null
                ? ''
                : JSON.stringify(pendingField.raw)
            : rawValue;
          const isPending = Boolean(pendingField);
          return (
            <div key={field} className={`field-row${isPending ? ' is-pending' : ''}`}>
              <label className="field">
                <span className="field-label">
                  {FIELD_LABELS[field]}
                  {field === 'address' ? <em className="optional">可以为空</em> : null}
                </span>
                {field === 'count' ? (
                  <input
                    type="text"
                    inputMode="numeric"
                    value={displayValue}
                    aria-label="数量"
                    onChange={(event) => onChange(field, event.target.value)}
                  />
                ) : (
                  <input
                    type="text"
                    value={displayValue}
                    aria-label={FIELD_LABELS[field]}
                    placeholder={field === 'address' ? '留空即使用缺省地址' : undefined}
                    onChange={(event) => onChange(field, event.target.value)}
                  />
                )}
                <small className="muted">{FIELD_HINTS[field]}</small>
              </label>

              {isPending ? (
                <div className="pending-box">
                  <p className="pending-title">待修正：导入的值没通过检查</p>
                  <p className="pending-message">{pendingField?.message}</p>
                  <p className="pending-current">
                    当前预览仍使用：
                    {field === 'count'
                      ? `${values.count}`
                      : field === 'name'
                        ? values.name || '（缺省称呼）'
                        : values.address || '（缺省地址）'}
                  </p>
                  <div className="pending-actions">
                    <span className="muted small">直接改上面的输入框即可修正；下面的按钮会放弃导入的这个值。</span>
                    <button type="button" className="ghost small" onClick={() => onPendingDiscard(field)}>
                      放弃该字段，保留旧值
                    </button>
                  </div>
                </div>
              ) : null}

              {!isPending && check?.warning ? (
                <p className="field-warning">{check.warning}</p>
              ) : null}
              {!isPending && check && !check.ok ? (
                <p className="field-error">{check.reason}</p>
              ) : null}
            </div>
          );
        })}
      </div>

      {lastLabel ? (
        <p className="import-status" role="status">
          最近导入：<strong>{lastLabel}</strong>
          {pending.length > 0 ? `，${pending.length} 个字段留在待修正区；可预览的消息照常运行。` : '，全部字段通过检查。'}
        </p>
      ) : null}
      {ignoredKeys.length > 0 ? (
        <p className="field-warning">导入里有未识别的字段：{ignoredKeys.join('、')}（已忽略）。</p>
      ) : null}

      <details className="import-box">
        <summary>导入另一组示例数据</summary>
        <p className="muted small">
          接受 <code>{'{ "name", "count", "address" }'}</code> 或 <code>{'{ "samples": { … } }'}</code>。
          没过检查的字段会留下待修正，其余字段立即生效。
        </p>
        <div className="import-examples">
          {IMPORT_EXAMPLES.map((example) => (
            <button
              type="button"
              key={example.id}
              className="ghost small"
              title={example.blurb}
              onClick={() => loadExample(example.payload)}
            >
              填入示例：{example.label}
            </button>
          ))}
        </div>
        <textarea
          ref={textareaRef}
          className="import-textarea"
          aria-label="导入示例数据"
          rows={9}
          spellCheck={false}
          value={importText}
          onChange={(event) => setImportText(event.target.value)}
          placeholder='{ "name": "张伟", "count": 2, "address": "东门取票处" }'
        />
        {importError ? <p className="field-error">{importError}</p> : null}
        <div className="import-actions">
          <button type="button" className="primary" onClick={handleImport} disabled={!importText.trim()}>
            导入并检查
          </button>
        </div>
      </details>
    </section>
  );
}
