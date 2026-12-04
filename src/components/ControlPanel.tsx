import { useRef } from 'react';
import type { Analysis, CaseState, FrameSpec, Mode, PivotKey, Vec } from '../physics/types';
import { PRESETS, type Preset } from '../physics/presets';
import { NumField, Section, SliderField } from './controls';

export interface FileStatus {
  kind: 'ok' | 'error' | 'info';
  text: string;
}

export interface ControlPanelProps {
  state: CaseState;
  analysis: Analysis;
  activePresetId: string | null;
  hasGhost: boolean;
  fileStatus: FileStatus | null;
  onMode: (m: Mode) => void;
  onFrame: (patch: Partial<FrameSpec>) => void;
  onSupport: (key: PivotKey, patch: Partial<Vec>) => void;
  onWireTotal: (v: number) => void;
  onLeftLen: (v: number) => void;
  onAngle: (deg: number) => void;
  onRelevel: () => void;
  onClearGhost: () => void;
  onLoadPreset: (p: Preset) => void;
  onSave: () => void;
  onOpenFile: (file: File) => void;
}

export default function ControlPanel(p: ControlPanelProps) {
  const { state: c, analysis: a } = p;
  const f = c.frame;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rightLen = c.wire.total - c.wire.leftLen;

  return (
    <section className="card" aria-label="参数控制">
      <h2>
        参数与挂法
        <span className="tag">坐标 / 长度均为练习单位</span>
      </h2>

      {/* 挂法切换 */}
      <div className="seg" role="tablist" aria-label="挂法选择">
        <button
          type="button"
          role="tab"
          aria-selected={c.mode === 'single'}
          className={c.mode === 'single' ? 'active' : ''}
          onClick={() => p.onMode('single')}
        >
          单点挂法
          <span className="desc">一根线 · 一个墙支点 P</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={c.mode === 'double'}
          className={c.mode === 'double' ? 'active' : ''}
          onClick={() => p.onMode('double')}
        >
          两点挂法
          <span className="desc">左右各一段 · P₁ / P₂</span>
        </button>
      </div>

      {/* 样例 */}
      <Section title="可核算样例" tag="点选载入">
        <div className="preset-grid">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={`preset-btn${p.activePresetId === preset.id ? ' active' : ''}`}
              onClick={() => p.onLoadPreset(preset)}
              title={preset.hint}
            >
              <span className="p-name">{preset.name}</span>
              <span className="p-hint">{preset.hint}</span>
            </button>
          ))}
        </div>
      </Section>

      {/* 画框、重心、角度 */}
      <Section title="画框尺寸 · 姿态 · 重心">
        <div className="field-grid">
          <NumField label="框宽" unit="u" value={f.width} min={20} max={200} step={1} onChange={(v) => p.onFrame({ width: v })} />
          <NumField label="框高" unit="u" value={f.height} min={20} max={200} step={1} onChange={(v) => p.onFrame({ height: v })} />
          <NumField label="框中心 C.x" unit="u" value={f.center.x} step={0.5} onChange={(v) => p.onFrame({ center: { ...f.center, x: v } })} />
          <NumField label="框中心 C.y" unit="u" value={f.center.y} step={0.5} onChange={(v) => p.onFrame({ center: { ...f.center, y: v } })} />
          <NumField label="重心偏移 G−C 的 x" unit="u" value={f.comOffset.x} step={0.5} onChange={(v) => p.onFrame({ comOffset: { ...f.comOffset, x: v } })} title="框体局部坐标：向右为正；也可直接在图上拖重心" />
          <NumField label="重心偏移 G−C 的 y" unit="u" value={f.comOffset.y} step={0.5} onChange={(v) => p.onFrame({ comOffset: { ...f.comOffset, y: v } })} title="框体局部坐标：沿框向下为正" />
          <NumField label="框重 W" unit="F" value={f.weight} min={0.1} max={1000} step={1} onChange={(v) => p.onFrame({ weight: v })} />
          <NumField label="接线点内缩（左右）" unit="u" value={f.anchorInsetX} min={0} max={60} step={0.5} onChange={(v) => p.onFrame({ anchorInsetX: v })} />
          <NumField label="接线点内缩（距顶）" unit="u" value={f.anchorInsetTop} min={0} max={60} step={0.5} onChange={(v) => p.onFrame({ anchorInsetTop: v })} />
        </div>
        <SliderField
          label="框子当前转角 θ（也可拖框顶 ↻ 手柄）"
          unit="°"
          value={f.angleDeg}
          min={-45}
          max={45}
          step={0.5}
          onChange={p.onAngle}
        />
        <div className="action-row">
          <button type="button" className="primary" onClick={p.onRelevel}>
            重新找平（求平衡角）
          </button>
          <button type="button" onClick={p.onClearGhost} disabled={!p.hasGhost} style={!p.hasGhost ? { opacity: 0.45 } : undefined}>
            清除调整前对照
          </button>
        </div>
      </Section>

      {/* 墙面支点 */}
      <Section title="墙面支点坐标" tag="可拖 · 可输数">
        <div className="field-grid">
          {c.mode === 'single' ? (
            <>
              <NumField label="P.x" unit="u" value={c.supports.single.x} step={0.5} onChange={(v) => p.onSupport('single', { x: v })} />
              <NumField label="P.y" unit="u" value={c.supports.single.y} step={0.5} onChange={(v) => p.onSupport('single', { y: v })} />
            </>
          ) : (
            <>
              <NumField label="P₁.x（左支点）" unit="u" value={c.supports.left.x} step={0.5} onChange={(v) => p.onSupport('left', { x: v })} />
              <NumField label="P₁.y" unit="u" value={c.supports.left.y} step={0.5} onChange={(v) => p.onSupport('left', { y: v })} />
              <NumField label="P₂.x（右支点）" unit="u" value={c.supports.right.x} step={0.5} onChange={(v) => p.onSupport('right', { x: v })} />
              <NumField label="P₂.y" unit="u" value={c.supports.right.y} step={0.5} onChange={(v) => p.onSupport('right', { y: v })} />
            </>
          )}
        </div>
        <div className="range-hint" style={{ marginTop: 6 }}>
          图上直接拖动支点圆点即可改位置；拖动时按住 <kbd>Shift</kbd> 可自由移动（不吸附 0.5u）。
        </div>
      </Section>

      {/* 挂线长度 / 松紧 */}
      <Section title="挂线总长与两头松紧">
        <SliderField
          label="挂线总长 L（左头 + 右头）"
          unit="u"
          value={c.wire.total}
          min={10}
          max={200}
          step={0.5}
          onChange={p.onWireTotal}
        />
        <SliderField
          label={`左头线长 ℓL（松紧） · 当前跨距 dL=${a.legs.L.span.toFixed(1)}u`}
          unit="u"
          value={c.wire.leftLen}
          min={0}
          max={c.wire.total}
          step={0.5}
          onChange={p.onLeftLen}
        />
        <SliderField
          label={`右头线长 ℓR（松紧） · 当前跨距 dR=${a.legs.R.span.toFixed(1)}u`}
          unit="u"
          value={rightLen}
          min={0}
          max={c.wire.total}
          step={0.5}
          onChange={(v) => p.onLeftLen(c.wire.total - v)}
        />
        <div className="wire-readout">
          <span>
            ℓL <b>{c.wire.leftLen.toFixed(1)}</b> + ℓR <b>{rightLen.toFixed(1)}</b>
          </span>
          <span>
            L = <b>{c.wire.total.toFixed(1)} u</b>
          </span>
        </div>
        <div className="range-hint">
          ℓ ≥ 跨距 d 该段才够得到支点并绷直受力；ℓ &lt; d 时图中显示红色缺口，该段不参与平衡。
          调短某一头就是「调紧」，调长就是「放松 / 留余量」。
        </div>
      </Section>

      {/* 文件 */}
      <Section title="案例文件" tag=".hangcase.json">
        <div className="file-row">
          <button type="button" className="primary" onClick={p.onSave}>
            保存当前案例
          </button>
          <button type="button" onClick={() => fileInputRef.current?.click()}>
            打开案例文件
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) p.onOpenFile(file);
              e.target.value = '';
            }}
          />
        </div>
        {p.fileStatus ? (
          <div
            className="file-status"
            style={{ color: p.fileStatus.kind === 'error' ? 'var(--bad)' : p.fileStatus.kind === 'ok' ? 'var(--good)' : 'var(--ink-3)' }}
          >
            {p.fileStatus.text}
          </div>
        ) : null}
        <div className="range-hint" style={{ marginTop: 6 }}>
          文件为纯 JSON 小文件，内含坐标、框尺寸、重心、支点与挂线设置；也可以把 .json 文件直接拖进网页打开。
        </div>
      </Section>
    </section>
  );
}
