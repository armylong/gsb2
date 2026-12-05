import type { HandoutDoc, LayoutSettings, PaperId } from '../model';
import { PAPERS } from '../model';

interface ToolbarProps {
  docs: HandoutDoc[];
  docId: string;
  onDocChange: (id: string) => void;
  settings: LayoutSettings;
  onSettingsChange: (patch: Partial<LayoutSettings>) => void;
  onUndo: () => void;
  onRedo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onPrint: () => void;
  onFitZoom: () => void;
  pageCount: number | null;
}

function Slider({
  label,
  ariaLabel,
  min,
  max,
  step,
  value,
  display,
  onChange,
}: {
  label: string;
  ariaLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="ctl ctl-slider">
      <span className="ctl-label">
        {label}
        <em className="ctl-value">{display}</em>
      </span>
      <input
        type="range"
        aria-label={ariaLabel}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function Toolbar({
  docs,
  docId,
  onDocChange,
  settings,
  onSettingsChange,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  onPrint,
  onFitZoom,
  pageCount,
}: ToolbarProps) {
  const zoomPct = Math.round(settings.zoom * 100);
  return (
    <header className="toolbar no-print">
      <div className="tb-brand">
        <span className="tb-logo">📄</span>
        <div>
          <h1>讲义分页校样</h1>
          <p>真实换行测量 · 标题与脚注联动 · 本地运行</p>
        </div>
      </div>

      <div className="tb-group tb-docs" role="tablist" aria-label="内置讲义">
        {docs.map((d) => (
          <button
            key={d.id}
            type="button"
            role="tab"
            aria-selected={d.id === docId}
            className={`doc-tab${d.id === docId ? ' is-active' : ''}`}
            onClick={() => onDocChange(d.id)}
            title={d.title}
          >
            {d.name}
          </button>
        ))}
      </div>

      <div className="tb-sep" />

      <div className="tb-group" role="group" aria-label="纸张大小">
        <span className="ctl-label">纸张</span>
        <div className="seg-control">
          {(Object.keys(PAPERS) as PaperId[]).map((pid) => (
            <button
              key={pid}
              type="button"
              aria-pressed={settings.paper === pid}
              className={`seg-btn${settings.paper === pid ? ' is-active' : ''}`}
              onClick={() => onSettingsChange({ paper: pid })}
            >
              {PAPERS[pid].name}
              <small>
                {PAPERS[pid].wMm}×{PAPERS[pid].hMm}
              </small>
            </button>
          ))}
        </div>
      </div>

      <Slider
        label="页边距"
        ariaLabel="页边距毫米"
        min={12}
        max={36}
        step={1}
        value={settings.marginMm}
        display={`${settings.marginMm} mm`}
        onChange={(v) => onSettingsChange({ marginMm: v })}
      />

      <div className="tb-group tb-font">
        <Slider
          label="正文字号"
          ariaLabel="正文字号像素"
          min={14}
          max={20}
          step={1}
          value={settings.fontSize}
          display={`${settings.fontSize} px`}
          onChange={(v) => onSettingsChange({ fontSize: v })}
        />
        <div className="font-presets" aria-label="字号快捷档">
          {[16, 17].map((fs) => (
            <button
              key={fs}
              type="button"
              className={`font-preset${settings.fontSize === fs ? ' is-active' : ''}`}
              aria-pressed={settings.fontSize === fs}
              title={`在 ${fs}px 档试排（临界脚注对照）`}
              onClick={() => onSettingsChange({ fontSize: fs })}
            >
              {fs}
            </button>
          ))}
        </div>
      </div>

      <div className="tb-sep" />

      <div className="tb-group tb-zoom">
        <button
          type="button"
          className="icon-btn"
          aria-label="缩小预览"
          onClick={() => onSettingsChange({ zoom: Math.max(0.5, Math.round((settings.zoom - 0.05) * 100) / 100) })}
        >
          −
        </button>
        <input
          type="range"
          aria-label="预览缩放百分比"
          min={50}
          max={130}
          step={2}
          value={zoomPct}
          onChange={(e) => onSettingsChange({ zoom: Number(e.target.value) / 100 })}
        />
        <button
          type="button"
          className="icon-btn"
          aria-label="放大预览"
          onClick={() => onSettingsChange({ zoom: Math.min(1.3, Math.round((settings.zoom + 0.05) * 100) / 100) })}
        >
          ＋
        </button>
        <button type="button" className="text-btn" onClick={onFitZoom} title="按窗口高度适应">
          适应 {zoomPct}%
        </button>
      </div>

      <div className="tb-spacer" />

      <div className="tb-group tb-history">
        <button type="button" className="tool-btn" onClick={onUndo} disabled={!canUndo} title="撤销（Ctrl/⌘+Z）">
          ↶ 撤销
        </button>
        <button type="button" className="tool-btn" onClick={onRedo} disabled={!canRedo} title="重做（Ctrl/⌘+Shift+Z）">
          ↷ 重做
        </button>
      </div>
      <button type="button" className="print-btn" onClick={onPrint}>
        🖨 打印 / 存 PDF
        {pageCount !== null && <small>共 {pageCount} 页</small>}
      </button>
    </header>
  );
}
