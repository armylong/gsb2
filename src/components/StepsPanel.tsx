import { useMemo, useState } from 'react';
import type { AcceptanceStep, KeyAction, PracticeConfig } from '../core/types';
import { KEY_ACTION_LABELS } from '../core/types';
import { useRuntime, useRuntimeState } from '../state/RuntimeContext';

interface Props {
  config: PracticeConfig;
  steps: AcceptanceStep[];
  onChange: (steps: AcceptanceStep[]) => void;
}

function ControlSelect({
  config,
  value,
  onChange,
  label,
}: {
  config: PracticeConfig;
  value: string;
  onChange: (id: string) => void;
  label: string;
}) {
  const baseRegions = config.regions.filter((r) => !r.dialogId);
  const dialogRegions = config.regions.filter((r) => r.dialogId);
  const renderGroup = (regions: typeof config.regions) =>
    regions.map((region) => {
      const controls = config.controls.filter((c) => c.regionId === region.id);
      if (controls.length === 0) return null;
      return (
        <optgroup key={region.id} label={`${region.label}（${region.role}）`}>
          {controls.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label} [{c.id}]
            </option>
          ))}
        </optgroup>
      );
    });

  return (
    <label className="form-row">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {renderGroup(baseRegions)}
        {dialogRegions.length > 0 && (
          <optgroup label="—— 弹窗内控件 ——">{renderGroup(dialogRegions)}</optgroup>
        )}
      </select>
    </label>
  );
}

export function StepsPanel({ config, steps, onChange }: Props) {
  const runtime = useRuntime();
  const state = useRuntimeState(runtime);
  const [title, setTitle] = useState('');
  const [startControlId, setStartControlId] = useState(config.controls[0]?.id ?? '');
  const [action, setAction] = useState<KeyAction>('Tab');
  const [expectedControlId, setExpectedControlId] = useState(config.controls[0]?.id ?? '');

  const regionOf = (controlId: string) =>
    config.controls.find((c) => c.id === controlId)?.regionId ?? '';
  const expectedRegionId = regionOf(expectedControlId);

  const validIds = useMemo(() => new Set(config.controls.map((c) => c.id)), [config]);

  const addStep = () => {
    if (!startControlId || !expectedControlId) return;
    const step: AcceptanceStep = {
      id: `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      title: title.trim() || `${KEY_ACTION_LABELS[action].split('（')[0]}：${startControlId} → ${expectedControlId}`,
      startControlId,
      action,
      expectedControlId,
      expectedRegionId,
    };
    onChange([...steps, step]);
    setTitle('');
  };

  const removeAt = (index: number) => onChange(steps.filter((_, i) => i !== index));
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const useCurrentFocus = () => {
    if (state.focusId) setStartControlId(state.focusId);
  };

  return (
    <div className="panel">
      <section className="card">
        <h2>① 采集验收步骤</h2>
        <p className="hint">
          选择起始控件与目标控件、键盘动作后保存为一步。起始控件可直接取练习页当前焦点。
        </p>
        <div className="form-grid">
          <label className="form-row">
            <span>步骤说明</span>
            <input
              type="text"
              value={title}
              placeholder="例如：Tab 跳过隐藏行进入侧栏"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <ControlSelect
            config={config}
            value={startControlId}
            onChange={setStartControlId}
            label="起始控件"
          />
          <div className="form-row">
            <span>键盘动作</span>
            <select value={action} onChange={(e) => setAction(e.target.value as KeyAction)}>
              {Object.entries(KEY_ACTION_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <ControlSelect
            config={config}
            value={expectedControlId}
            onChange={setExpectedControlId}
            label="目标控件（预期）"
          />
          <div className="form-row">
            <span>预期分区（自动）</span>
            <input type="text" value={expectedRegionId} readOnly />
          </div>
        </div>
        <div className="button-row">
          <button type="button" className="btn" onClick={useCurrentFocus}>
            取当前焦点为起始（{state.focusId ?? 'body'}）
          </button>
          <button type="button" className="btn btn--primary" onClick={addStep}>
            保存为第 {steps.length + 1} 步
          </button>
        </div>
      </section>

      <section className="card">
        <h2>② 步骤序列（{steps.length}）</h2>
        {steps.length === 0 && <p className="hint">还没有步骤，先在上方采集。</p>}
        <ol className="step-list">
          {steps.map((step, i) => {
            const stale =
              !validIds.has(step.startControlId) || !validIds.has(step.expectedControlId);
            return (
              <li key={step.id} className={`step-item ${stale ? 'is-stale' : ''}`}>
                <div className="step-item__head">
                  <span className="step-item__index">{i + 1}</span>
                  <span className="step-item__title">{step.title}</span>
                  {stale && <span className="badge badge--warn">引用控件已失效</span>}
                </div>
                <div className="step-item__flow">
                  <code>{step.startControlId}</code>
                  <span className="arrow">── {KEY_ACTION_LABELS[step.action].split('（')[0]} ──▶</span>
                  <code>{step.expectedControlId}</code>
                  <span className="muted">@ {step.expectedRegionId}</span>
                </div>
                <div className="step-item__ops">
                  <button type="button" className="btn btn--mini" onClick={() => move(i, -1)} disabled={i === 0}>
                    上移
                  </button>
                  <button type="button" className="btn btn--mini" onClick={() => move(i, 1)} disabled={i === steps.length - 1}>
                    下移
                  </button>
                  <button type="button" className="btn btn--mini btn--danger" onClick={() => removeAt(i)}>
                    删除
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
