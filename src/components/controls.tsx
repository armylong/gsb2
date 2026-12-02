import { useEffect, useRef, useState, type ReactNode } from 'react';
import { fmtNum } from '../lib/weigh';

/* ---------------------------------- 卡片 ---------------------------------- */

export function Card({
  title,
  icon,
  extra,
  children,
  className = '',
  id,
}: {
  title?: ReactNode;
  icon?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section className={`card ${className}`} id={id}>
      {title !== undefined && (
        <header className="card-head">
          <h2 className="card-title">
            {icon ? <span className="card-icon" aria-hidden>{icon}</span> : null}
            <span>{title}</span>
          </h2>
          {extra ? <div className="card-extra">{extra}</div> : null}
        </header>
      )}
      <div className="card-body">{children}</div>
    </section>
  );
}

/* --------------------------------- 数字输入 --------------------------------- */

interface CommitNumberInputProps {
  value: number;
  onCommit: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  ariaLabel?: string;
  className?: string;
  /** 失焦/提交时的展示格式；默认去掉浮点尾差 */
  format?: (v: number) => string;
  invalid?: boolean;
}

/**
 * 本地维护输入文本，回车或失焦时才提交解析后的数字。
 * 外部值因级联/样例载入而变化、且输入框未聚焦时，文本同步为规范值。
 */
export function CommitNumberInput({
  value,
  onCommit,
  min,
  max,
  step,
  ariaLabel,
  className = '',
  format,
  invalid,
}: CommitNumberInputProps) {
  const formatValue = format ?? ((v: number) => (Number.isFinite(v) ? String(parseFloat(v.toFixed(4))) : ''));
  const [text, setText] = useState<string>(formatValue(value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(formatValue(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const commit = () => {
    focused.current = false;
    const parsed = Number.parseFloat(text);
    if (Number.isFinite(parsed)) {
      let next = parsed;
      if (min !== undefined && next < min) next = min;
      if (max !== undefined && next > max) next = max;
      if (next !== value) onCommit(next);
      setText(formatValue(next));
    } else {
      setText(formatValue(value));
    }
  };

  return (
    <input
      type="number"
      inputMode="decimal"
      className={`num-input ${invalid ? 'num-input-invalid' : ''} ${className}`}
      value={text}
      step={step}
      min={min}
      max={max}
      aria-label={ariaLabel}
      onFocus={() => {
        focused.current = true;
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          (e.target as HTMLInputElement).blur();
        }
        if (e.key === 'Escape') {
          setText(formatValue(value));
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}

/** 带标签与单位的数字字段 */
export function NumberField({
  label,
  value,
  onCommit,
  unit,
  min = 0,
  step,
  ariaLabel,
  invalid,
  hint,
  compact,
}: {
  label: ReactNode;
  value: number;
  onCommit: (v: number) => void;
  unit?: string;
  min?: number;
  step?: number;
  ariaLabel?: string;
  invalid?: boolean;
  hint?: ReactNode;
  compact?: boolean;
}) {
  return (
    <label className={`number-field ${compact ? 'number-field-compact' : ''}`}>
      <span className="number-field-label">{label}</span>
      <span className="number-field-control">
        <CommitNumberInput
          value={value}
          onCommit={onCommit}
          min={min}
          step={step}
          ariaLabel={ariaLabel ?? (typeof label === 'string' ? label : undefined)}
          invalid={invalid}
        />
        {unit ? <span className="number-field-unit">{unit}</span> : null}
      </span>
      {hint ? <span className="number-field-hint">{hint}</span> : null}
    </label>
  );
}

/* --------------------------------- 色泥标识 --------------------------------- */

export function ColorDot({ hex, size = 12, title }: { hex: string; size?: number; title?: string }) {
  return (
    <span
      className="color-dot"
      style={{ width: size, height: size, background: hex }}
      title={title}
      aria-hidden
    />
  );
}

export function ColorChip({
  color,
  name,
  onRemove,
}: {
  color: { id: string; name: string; hex: string };
  name?: string;
  onRemove?: () => void;
}) {
  return (
    <span className="color-chip">
      <ColorDot hex={color.hex} />
      <span>{name ?? color.name}</span>
      {onRemove ? (
        <button type="button" className="chip-x" onClick={onRemove} aria-label={`移除 ${color.name}`}>
          ×
        </button>
      ) : null}
    </span>
  );
}

/* ---------------------------------- 徽章 ---------------------------------- */

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'accent';
  children: ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/* --------------------------------- 小工具 --------------------------------- */

export function timeText(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export function gramsText(v: number, maxDec = 2): string {
  return `${fmtNum(v, maxDec)} g`;
}
