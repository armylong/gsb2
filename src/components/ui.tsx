import { useMemo } from 'react';
import type { Sample } from '../core/types';
import { countSample } from '../core/engine';
import { MapLayers } from './MapLayers';

export function SectionTitle({ children, index }: { children: React.ReactNode; index?: number }) {
  return (
    <h2 className="section-title">
      {index !== undefined && <span className="num">{index}</span>}
      {children}
    </h2>
  );
}

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  /** 数字框显示时取整(平移量可能被拖拽写成小数)。 */
  roundDisplay?: boolean;
}

export function SliderField({ label, value, min, max, step = 1, onChange, roundDisplay }: SliderFieldProps) {
  const display = roundDisplay ? Math.round(value) : value;
  return (
    <div className="field-row">
      <label>{label}</label>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={label}
      />
      <input
        className="num-input"
        type="number"
        min={min}
        max={max}
        step={step}
        value={display}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
        aria-label={`${label}数值`}
      />
    </div>
  );
}

/** 样片卡片里的小缩略图: 用默认网格渲染同一套图层。 */
export function SampleThumb({ sample }: { sample: Sample }) {
  const result = useMemo(
    () => countSample(sample, sample.defaultGrid, 'center', []),
    [sample],
  );
  return (
    <svg
      viewBox={`0 0 ${sample.width} ${sample.height}`}
      style={{ width: 54, height: 39, flex: 'none', borderRadius: 6, border: '1px solid var(--hairline)', background: '#fcfcfb' }}
      aria-hidden="true"
    >
      <MapLayers
        sample={sample}
        result={result}
        showHeaders={false}
        showRingLabels={false}
        idPrefix={`thumb-${sample.id}`}
      />
    </svg>
  );
}
