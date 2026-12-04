import type { ReactNode } from 'react';

/** 数字输入框：合法数字即时提交；允许临时输入中间态。 */
export function NumField(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  className?: string;
  title?: string;
}) {
  const { label, value, onChange, min, max, step, unit, className, title } = props;
  return (
    <label className={`field ${className ?? ''}`} title={title}>
      <span>
        {label}
        {unit ? <span className="unit"> {unit}</span> : null}
      </span>
      <input
        className="num-input"
        type="number"
        value={Number.isFinite(value) ? Math.round(value * 1000) / 1000 : ''}
        min={min}
        max={max}
        step={step ?? 1}
        onChange={(e) => {
          const n = parseFloat(e.target.value);
          if (Number.isFinite(n)) onChange(n);
        }}
      />
    </label>
  );
}

/** 滑块 + 数字输入组合。 */
export function SliderField(props: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: ReactNode;
}) {
  const { label, value, onChange, min, max, step = 0.5, unit, hint } = props;
  return (
    <div className="field full">
      <label>
        <span>
          {label}
          {unit ? <span className="unit"> {unit}</span> : null}
        </span>
      </label>
      <div className="slider-row">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          aria-label={label}
        />
        <input
          className="num-input"
          type="number"
          min={min}
          max={max}
          step={step}
          value={Math.round(value * 100) / 100}
          onChange={(e) => {
            const n = parseFloat(e.target.value);
            if (Number.isFinite(n)) onChange(n);
          }}
          aria-label={`${label}数值`}
        />
      </div>
      {hint ? <div className="range-hint">{hint}</div> : null}
    </div>
  );
}

export function Section(props: { title: string; tag?: string; children: ReactNode; id?: string }) {
  return (
    <section className="control-section" id={props.id}>
      <h2>
        {props.title}
        {props.tag ? <span className="tag">{props.tag}</span> : null}
      </h2>
      {props.children}
    </section>
  );
}

export const COLORS = {
  legL: '#2a78d6',
  legR: '#eb6834',
  ink: '#1c2430',
  pivot: '#334155',
  com: '#be185d',
  ghost: '#94a3b8',
  good: '#008300',
  warn: '#b45309',
  bad: '#c62828',
  grid: '#e6e0d1',
  gridMinor: '#f0ece0',
  surface: '#fbfaf6',
  frameWood: '#e7d3a7',
  frameStroke: '#7c5a2e',
  mat: '#fbf6ea',
};
