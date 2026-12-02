import type { Spec } from '../braille/types';
import { MAX_COLS, MAX_LINES_PER_PAGE, MIN_COLS, MIN_LINES_PER_PAGE } from '../braille/layout';

export type SpecKey = 'wide' | 'narrow';

interface SpecControlsProps {
  activeKey: SpecKey;
  wideSpec: Spec;
  narrowSpec: Spec;
  onActiveKeyChange: (key: SpecKey) => void;
  onSpecChange: (key: SpecKey, spec: Spec) => void;
  onResetDefaults: () => void;
}

function NumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="num-field">
      <span className="num-field-label">{label}</span>
      <input
        type="number"
        className="num-input"
        value={value}
        min={min}
        max={max}
        step={1}
        onChange={(e) => {
          const v = Number.parseInt(e.target.value, 10);
          if (!Number.isNaN(v)) onChange(v);
        }}
        onBlur={(e) => {
          const v = Number.parseInt(e.target.value, 10);
          if (!Number.isNaN(v)) onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      <span className="num-field-range">
        {min}–{max}
      </span>
    </label>
  );
}

export function SpecControls({
  activeKey,
  wideSpec,
  narrowSpec,
  onActiveKeyChange,
  onSpecChange,
  onResetDefaults,
}: SpecControlsProps) {
  const activeSpec = activeKey === 'wide' ? wideSpec : narrowSpec;
  return (
    <div className="spec-controls">
      <div className="spec-segment" role="tablist" aria-label="选择校样规格">
        <button
          type="button"
          role="tab"
          aria-selected={activeKey === 'wide'}
          className={activeKey === 'wide' ? 'is-active' : ''}
          onClick={() => onActiveKeyChange('wide')}
        >
          宽版
          <small>
            {wideSpec.cols} 格 × {wideSpec.linesPerPage} 行
          </small>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeKey === 'narrow'}
          className={activeKey === 'narrow' ? 'is-active' : ''}
          onClick={() => onActiveKeyChange('narrow')}
        >
          窄版
          <small>
            {narrowSpec.cols} 格 × {narrowSpec.linesPerPage} 行
          </small>
        </button>
      </div>

      <div className="spec-fields">
        <NumberField
          label="每行格数"
          value={activeSpec.cols}
          min={MIN_COLS}
          max={MAX_COLS}
          onChange={(cols) => onSpecChange(activeKey, { ...activeSpec, cols })}
        />
        <NumberField
          label="每页行数"
          value={activeSpec.linesPerPage}
          min={MIN_LINES_PER_PAGE}
          max={MAX_LINES_PER_PAGE}
          onChange={(linesPerPage) => onSpecChange(activeKey, { ...activeSpec, linesPerPage })}
        />
        <button type="button" className="ghost-btn" onClick={onResetDefaults} title="恢复宽 32×12 / 窄 18×12">
          恢复默认规格
        </button>
      </div>
    </div>
  );
}
