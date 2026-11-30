import type { FieldDef, FieldValue } from '../engine/types';

interface Props {
  field: FieldDef;
  value: FieldValue;
  /** 只读模式用于"另一侧对照"，编辑模式用于共享输入与运行态再编辑 */
  readOnly?: boolean;
  onChange?: (value: FieldValue) => void;
  testIdPrefix?: string;
}

/** 按字段类型渲染输入控件；值一律走受控回调 */
export function FieldInput({ field, value, readOnly, onChange, testIdPrefix = 'field' }: Props) {
  const tid = (suffix: string) => `${testIdPrefix}-${field.id}-${suffix}`;

  if (field.rule.kind === 'number') {
    return readOnly ? (
      <span className="stored-value" data-testid={tid('ro')}>
        {value === null || value === '' ? '（空）' : String(value)}
      </span>
    ) : (
      <input
        type="number"
        data-testid={tid('input')}
        value={value === null ? '' : String(value)}
        placeholder="未填"
        onChange={(e) => onChange?.(e.target.value === '' ? null : Number(e.target.value))}
      />
    );
  }

  if (field.rule.kind === 'date') {
    return readOnly ? (
      <span className="stored-value" data-testid={tid('ro')}>
        {value === '' ? '（空）' : String(value)}
      </span>
    ) : (
      <input
        type="date"
        data-testid={tid('input')}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange?.(e.target.value)}
      />
    );
  }

  if (field.rule.kind === 'singleCheckbox') {
    return readOnly ? (
      <span className="stored-value" data-testid={tid('ro')}>
        {value === true ? '已勾选' : '未勾选'}
      </span>
    ) : (
      <label>
        <input
          type="checkbox"
          data-testid={tid('input')}
          checked={value === true}
          onChange={(e) => onChange?.(e.target.checked)}
        />
        {field.rule.mustBeChecked ? '必勾项' : '勾选'}
      </label>
    );
  }

  // checkboxGroup
  const selected = Array.isArray(value) ? value : [];
  const toggle = (optValue: string, checked: boolean) => {
    const next = checked ? [...selected, optValue] : selected.filter((v) => v !== optValue);
    onChange?.(next);
  };
  return (
    <div className="checkbox-options" data-testid={tid('group')}>
      {field.rule.options.map((opt) => (
        <label key={opt.value}>
          <input
            type="checkbox"
            data-testid={tid(`opt-${opt.value}`)}
            checked={selected.includes(opt.value)}
            disabled={readOnly}
            onChange={(e) => toggle(opt.value, e.target.checked)}
          />
          {opt.label}
        </label>
      ))}
      {readOnly && (
        <span className="stored-value" data-testid={tid('ro')}>
          {selected.length ? selected.join('、') : '（未选）'}
        </span>
      )}
    </div>
  );
}
