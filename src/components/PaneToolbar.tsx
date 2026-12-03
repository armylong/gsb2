export interface PaneViewport {
  id: string;
  label: string;
  /** Exact CSS width of the preview iframe, i.e. the page's layout viewport. */
  width: number;
  /** Share of the pane width the picture occupies. */
  columnPct: number;
  frameRatio: number;
  frameLabel: string;
}

export const FRAME_PRESETS = [
  { label: '16:10 同画幅', ratio: '1.6' },
  { label: '16:9 横图', ratio: '1.7778' },
  { label: '2:3 竖裁', ratio: '0.6667' },
];

interface Props {
  viewports: PaneViewport[];
  onViewportsChange: (next: PaneViewport[]) => void;
}

export function PaneToolbar({ viewports, onViewportsChange }: Props) {
  const patch = (index: number, value: Partial<PaneViewport>) => {
    onViewportsChange(viewports.map((vp, i) => (i === index ? { ...vp, ...value } : vp)));
  };

  return (
    <div className="pane-toolbar">
      {viewports.map((vp, index) => (
        <div key={vp.id} className="vp-control">
          <div className="vp-control-title">
            <span className="vp-dot" />
            预览 {index + 1} · {vp.label}
          </div>
          <div className="vp-control-fields">
            <label>
              <span>布局宽度</span>
              <input
                type="number"
                min={320}
                max={2000}
                step={1}
                value={vp.width}
                onChange={(e) => patch(index, { width: clampInt(e.target.value, 320, 2000, 320) })}
              />
            </label>
            <label>
              <span>占栏 %</span>
              <input
                type="number"
                min={20}
                max={100}
                step={1}
                value={vp.columnPct}
                onChange={(e) => patch(index, { columnPct: clampInt(e.target.value, 20, 100, 100) })}
              />
            </label>
            <label>
              <span>画面</span>
              <select
                value={vp.frameLabel}
                onChange={(e) => {
                  const frame = FRAME_PRESETS.find((p) => p.label === e.target.value);
                  if (frame) patch(index, { frameLabel: frame.label, frameRatio: Number(frame.ratio) });
                }}
              >
                {FRAME_PRESETS.map((frame) => (
                  <option key={frame.label} value={frame.label}>
                    {frame.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="vp-column-presets">
            {[25, 33, 50, 66, 100].map((pct) => (
              <button
                key={pct}
                className={`chip-btn ${vp.columnPct === pct ? 'active' : ''}`}
                onClick={() => patch(index, { columnPct: pct })}
              >
                {pct}%
              </button>
            ))}
          </div>
          <div className="vp-derived mono">
            图宽度 ≈ {Math.round((vp.width - 36) * (vp.columnPct / 100))} px（含舞台内边距 36px）
          </div>
        </div>
      ))}
    </div>
  );
}

function clampInt(raw: string, min: number, max: number, fallback: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
