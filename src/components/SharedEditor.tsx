import type { FieldValue, FormDefinition } from '../engine/types';
import { FieldInput } from './FieldInput';

interface Props {
  /** 以 v1 字段顺序为骨架，v2 新增字段追加在末尾；同名 id 只出现一次 */
  fields: FormDefinition[];
  values: Record<string, FieldValue>;
  onChange: (fieldId: string, value: FieldValue) => void;
}

/** 共享试填输入：同一组输入编辑一次，同时带入两版 */
export function SharedEditor({ fields, values, onChange }: Props) {
  // 稳定 id 去重，保留首次出现顺序
  const seen = new Set<string>();
  const merged: { id: string; label: string; field: (typeof fields)[number]['fields'][number]; onlyIn?: string }[] = [];
  for (const form of fields) {
    for (const f of form.fields) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      const onlyIn = fields.length > 1 && fields.every((fm) => !fm.fields.some((x) => x.id === f.id))
        ? form.versionId
        : undefined;
      merged.push({ id: f.id, label: f.label, field: f, onlyIn });
    }
  }

  return (
    <div className="panel shared-editor" data-testid="shared-editor">
      <h2>共享试填输入（按稳定字段 id 对齐）</h2>
      <p className="field-help" style={{ marginTop: 0 }}>
        在这里编辑一次，同一组值会分别带入两版执行。改名字段仍按 id 对应。
      </p>
      {merged.map(({ id, field, onlyIn }) => {
        const value = id in values ? values[id] : field.defaultValue;
        return (
          <div className="field-row" key={id} data-testid={`shared-row-${id}`}>
            <div className="field-head">
              <span className="field-label">{field.label}</span>
              <span className="field-id">{id}</span>
            </div>
            <div className="pill-row" style={{ marginBottom: 4 }}>
              <span className="tag tag-info">{field.type}</span>
              <span className="tag tag-muted">第 {field.section} 段</span>
              {onlyIn && <span className="tag tag-warn">仅存在于 {onlyIn}</span>}
              <span className="tag tag-muted">
                默认值 {formatDefault(field.defaultValue)}
              </span>
            </div>
            <FieldInput
              field={field}
              value={value}
              onChange={(v) => onChange(id, v)}
              testIdPrefix="shared"
            />
          </div>
        );
      })}
    </div>
  );
}

function formatDefault(v: FieldValue): string {
  if (v === null || v === '') return '（空）';
  if (Array.isArray(v)) return v.length ? `[${v.join(', ')}]` : '[]';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}
