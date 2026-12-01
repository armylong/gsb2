import { useMemo } from 'react';
import type { HandleKind, LayerKind } from '../lib/types';
import type { Arc } from '../lib/geometry';
import { fmtSpan } from '../lib/geometry';
import { OCCLUSION_PRESETS } from '../lib/presets';
import { derivePlan } from '../lib/store';
import type { Plan } from '../lib/types';
import { AzimuthRing } from './AzimuthRing';
import { ArcList, SegmentList } from './ArcEditor';

interface PlanCardProps {
  plan: Plan
  index: number
  totalPlans: number
  defaultArc: Arc
  onMoveHandle: (layer: LayerKind, index: number, handle: HandleKind, angle: number) => void
  onShiftArc: (layer: LayerKind, index: number, delta: number) => void
  onSelect: (layer: LayerKind, index: number, handle: HandleKind) => void
  onSetArc: (layer: LayerKind, index: number, start: number, span: number) => void
  onAddArc: (layer: LayerKind, arc: Arc) => void
  onRemoveArc: (layer: LayerKind, index: number) => void
  onSetSnap: (enabled: boolean) => void
  onSetHighlight: (arc: Arc | null) => void
  onApplyPreset: (presetId: string) => void
  onDuplicate: () => void
  onRemove: () => void
  onRename: (name: string) => void
}

export function PlanCard(props: PlanCardProps) {
  const { plan } = props;
  const derived = useMemo(() => derivePlan(plan), [plan]);
  const addArc = (layer: LayerKind) => props.onAddArc(layer, { ...props.defaultArc });

  return (
    <section className="plan-card" aria-label={plan.name}>
      <header className="plan-header">
        <input
          className="plan-name-input"
          value={plan.name}
          aria-label="方案名称"
          onChange={(e) => props.onRename(e.target.value)}
        />
        <div className="plan-actions">
          <button type="button" className="ghost-btn" onClick={props.onDuplicate}>
            复制方案
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={props.onRemove}
            disabled={props.totalPlans <= 1}
            aria-label="删除该方案"
            title="删除该方案"
          >
            ✕
          </button>
        </div>
      </header>

      <div className="ring-wrap">
        <AzimuthRing
          plan={plan}
          highlight={plan.highlight}
          onMoveHandle={props.onMoveHandle}
          onShiftArc={props.onShiftArc}
          onSelect={props.onSelect}
          onAddArc={props.onAddArc}
        />
        <div className="ring-center" aria-live="polite">
          <span className="ring-center-label">可见天空</span>
          <strong className="ring-center-value">{fmtSpan(derived.visibleTotal)}</strong>
          <span className="ring-center-sub">共同 {fmtSpan(derived.sharedTotal)}</span>
        </div>
      </div>

      <div className="control-row">
        <label className="switch">
          <input
            type="checkbox"
            checked={plan.snapEnabled}
            onChange={(e) => props.onSetSnap(e.target.checked)}
          />
          <span>吸附界标</span>
        </label>
        <label className="switch">
          <span className="layer-indicator layer-indicator-candidate" aria-hidden />
          候选 {plan.candidates.length}
        </label>
        <label className="switch">
          <span className="layer-indicator layer-indicator-occlusion" aria-hidden />
          遮挡 {plan.occlusions.length}
        </label>
      </div>

      <details className="preset-box" open={props.index === 0}>
        <summary>内置遮挡示例</summary>
        <div className="preset-buttons">
          {OCCLUSION_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="ghost-btn preset-btn"
              title={preset.description}
              onClick={() => props.onApplyPreset(preset.id)}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </details>

      <div className="editor-grid">
        <div className="editor-panel">
          <h3 className="panel-title">
            <span className="layer-indicator layer-indicator-candidate" aria-hidden />
            候选观察窗口
          </h3>
          <ArcList
            plan={plan}
            layer="candidate"
            arcs={plan.candidates}
            onSetArc={props.onSetArc}
            onRemoveArc={props.onRemoveArc}
            onAddArc={addArc}
            onSelect={props.onSelect}
          />
        </div>
        <div className="editor-panel">
          <h3 className="panel-title">
            <span className="layer-indicator layer-indicator-occlusion" aria-hidden />
            固定遮挡
          </h3>
          <ArcList
            plan={plan}
            layer="occlusion"
            arcs={plan.occlusions}
            onSetArc={props.onSetArc}
            onRemoveArc={props.onRemoveArc}
            onAddArc={addArc}
            onSelect={props.onSelect}
          />
        </div>
      </div>

      <div className="result-grid">
        <div className="result-panel">
          <h3 className="panel-title">
            扣除遮挡后的可见段
            <span className="panel-count">{derived.visibleUnion.length}</span>
          </h3>
          <SegmentList
            segments={derived.visibleUnion}
            highlight={plan.highlight}
            fullCovered={derived.fullCovered}
            onHighlight={props.onSetHighlight}
          />
        </div>
        <div className={`result-panel ${derived.sharedTotal > 0 ? 'has-shared' : ''}`}>
          <h3 className="panel-title">
            所有窗口共同露出
            <span className="panel-count">{derived.sharedVisible.length}</span>
          </h3>
          {derived.sharedTotal > 0 ? (
            <SegmentList
              segments={derived.sharedVisible}
              highlight={plan.highlight}
              fullCovered={false}
              onHighlight={props.onSetHighlight}
            />
          ) : (
            <div className="empty-state" role="status">
              这些窗口没有同时露出的同一段天空。
            </div>
          )}
        </div>
      </div>

      <p className="kbd-hint">
        点选手柄后用 <kbd>←</kbd><kbd>→</kbd> 细调 1°，按住 <kbd>Alt</kbd> 为 0.5°，
        <kbd>Shift</kbd> 为整段平移；双击环带可新增一段。
      </p>
    </section>
  );
}
