import {
  PARAM_RANGE,
  SAMPLE_COUNTS,
  formatNumber,
  formatPercent,
  formatSignedTime,
  getGeometry,
  sampleGridIndex,
  statusShort,
  type AlignMode,
  type FrozenRef,
  type SamplePoint,
  type SceneParams,
} from "../lib/transit.ts";

interface Props {
  params: SceneParams;
  n: number;
  ref: FrozenRef | null;
  align: AlignMode;
  refSamples: SamplePoint[] | null;
  deepest: SamplePoint;
  onParam: (key: keyof SceneParams, value: number) => void;
  onSamples: (n: number) => void;
  onFreeze: () => void;
  onRemoveRef: () => void;
  onAlign: (mode: AlignMode) => void;
  onReset: () => void;
  presetTitle: string;
}

function Slider({
  id,
  label,
  hint,
  value,
  min,
  max,
  step,
  display,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="slider-row">
      <label className="slider-label" htmlFor={id}>
        <span className="name">{label}</span>
        <span className="value">{display}</span>
      </label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={display}
      />
      <div className="slider-label" style={{ marginTop: 1 }}>
        <span className="hint">{hint}</span>
        <span className="hint" style={{ fontVariantNumeric: "tabular-nums" }}>
          {formatNumber(min, 2)}–{formatNumber(max, 2)}
        </span>
      </div>
    </div>
  );
}

export default function Controls({
  params,
  n,
  ref,
  align,
  refSamples,
  deepest,
  onParam,
  onSamples,
  onFreeze,
  onRemoveRef,
  onAlign,
  onReset,
  presetTitle,
}: Props) {
  const g = getGeometry(params);
  const idx = sampleGridIndex(n);
  const spacing = (2 * 3) / Math.max(1, n - 1);
  const refG = ref ? getGeometry(ref.params) : null;

  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>几何条件</h2>
          <span className="sub">{statusShort(g)}</span>
        </div>
        <div className="section">
          <Slider
            id="slider-r"
            label="行星半径 r"
            hint="相对恒星半径"
            value={params.r}
            min={PARAM_RANGE.r.min}
            max={PARAM_RANGE.r.max}
            step={PARAM_RANGE.r.step}
            display={`${formatNumber(params.r, 2)} R*`}
            onChange={(v) => onParam("r", v)}
          />
          <Slider
            id="slider-b"
            label="最近距离 b"
            hint="轨迹到星心"
            value={params.b}
            min={PARAM_RANGE.b.min}
            max={PARAM_RANGE.b.max}
            step={PARAM_RANGE.b.step}
            display={`${formatNumber(params.b, 2)} R*`}
            onChange={(v) => onParam("b", v)}
          />
          <Slider
            id="slider-v"
            label="通过速度 v"
            hint="越快，凌星越短"
            value={params.v}
            min={PARAM_RANGE.v.min}
            max={PARAM_RANGE.v.max}
            step={PARAM_RANGE.v.step}
            display={`${formatNumber(params.v, 2)} R*/t`}
            onChange={(v) => onParam("v", v)}
          />
          <Slider
            id="slider-t0"
            label="最接近时刻 t₀"
            hint="轨迹在时间轴上的位置"
            value={params.t0}
            min={PARAM_RANGE.t0.min}
            max={PARAM_RANGE.t0.max}
            step={PARAM_RANGE.t0.step}
            display={formatNumber(params.t0, 2)}
            onChange={(v) => onParam("t0", v)}
          />
          <div className="stat-inline">
            <span>外切临界 b = 1 + r</span>
            <b>{formatNumber(1 + params.r, 2)} R*</b>
          </div>
          <div className="stat-inline">
            <span>内切临界 b = |1 − r|</span>
            <b>{formatNumber(Math.abs(1 - params.r), 2)} R*</b>
          </div>
          <p className="field-note">
            b &gt; 1 + r 未接触；|1 − r| &lt; b ≤ 1 + r 擦过；b ≤ |1 − r| 完整经过。
            右侧滑块选择的值恰好落在临界线上时，按相切处理，读数保持连续。
          </p>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>采样</h2>
          <span className="sub">N = {n}</span>
        </div>
        <div className="section">
          <div className="slider-row">
            <label className="slider-label" htmlFor="slider-n">
              <span className="name">采样点数</span>
              <span className="value">
                {n} / {SAMPLE_COUNTS[SAMPLE_COUNTS.length - 1]}
              </span>
            </label>
            <input
              id="slider-n"
              type="range"
              min={0}
              max={SAMPLE_COUNTS.length - 1}
              step={1}
              value={idx}
              onChange={(e) => onSamples(SAMPLE_COUNTS[Number(e.target.value)])}
              aria-valuetext={`${n} 个采样点`}
            />
            <div className="slider-label" style={{ marginTop: 1 }}>
              <span className="hint">
                固定时间网格 · 间隔 {formatNumber(spacing, 3)} t
              </span>
            </div>
          </div>
          <div className="stat-inline">
            <span>采样最深</span>
            <b>
              {formatPercent(deepest.covered, 2)} · t {formatNumber(deepest.t, 2)}
            </b>
          </div>
          <div className="stat-inline">
            <span>采样到最近时刻</span>
            <b>{formatNumber(Math.abs(deepest.t - params.t0), 2)} t</b>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>冻结参照</h2>
          <span className="sub">可叠加</span>
        </div>
        <div className="section">
          {!ref && (
            <>
              <div className="ref-empty">
                参照曲线会保留“冻结”那一刻的几何与采样，之后改动当前场景不会影响它。
              </div>
              <div className="ref-actions" style={{ marginTop: 10 }}>
                <button className="btn" type="button" onClick={onFreeze}>
                  冻结当前为参照
                </button>
              </div>
            </>
          )}

          {ref && refG && (
            <>
              <div className="ref-info">
                <div className="ref-title">
                  <span
                    className="line-key"
                    style={{
                      background:
                        "repeating-linear-gradient(90deg, var(--series-3) 0 5px, transparent 5px 8px)",
                    }}
                  />
                  {ref.origin}
                </div>
                <div className="ref-sub">
                  r {formatNumber(ref.params.r, 2)} · b {formatNumber(ref.params.b, 2)} · v{" "}
                  {formatNumber(ref.params.v, 2)} · t₀ {formatSignedTime(ref.params.t0, 2)}
                  <br />
                  N = {ref.n} · {statusShort(refG)} · 最深{" "}
                  {formatPercent(refG.maxCovered, 2)}
                </div>
              </div>
              {refSamples && (
                <div className="stat-inline" style={{ marginTop: 8 }}>
                  <span>参照采样最深</span>
                  <b>
                    {formatPercent(
                      refSamples.reduce((lo, p) => (p.flux < lo.flux ? p : lo), refSamples[0]).covered,
                      2,
                    )}
                  </b>
                </div>
              )}
              <div className="align-row">
                <div className="seg" role="group" aria-label="参照对齐方式">
                  <button
                    type="button"
                    aria-pressed={align === "time"}
                    onClick={() => onAlign("time")}
                  >
                    同一时间基准
                  </button>
                  <button
                    type="button"
                    aria-pressed={align === "midpoint"}
                    onClick={() => onAlign("midpoint")}
                  >
                    各自最暗时刻
                  </button>
                </div>
              </div>
              <p className="field-note">
                {align === "time"
                  ? "两条曲线按原始时刻叠加；改动 t₀ 或速度时它们会错开。"
                  : "把参照的最暗时刻搬到当前曲线的最暗时刻，比较形状与深度。"}
              </p>
              <div className="ref-actions" style={{ marginTop: 8 }}>
                <button className="btn small" type="button" onClick={onFreeze}>
                  用当前覆盖参照
                </button>
                <button className="btn small ghost" type="button" onClick={onRemoveRef}>
                  移除参照
                </button>
              </div>
            </>
          )}
          <div className="section-title" style={{ marginTop: 16 }}>
            <span>练习</span>
          </div>
          <div className="stat-inline">
            <span>当前练习</span>
            <b style={{ maxWidth: "62%" }}>{presetTitle}</b>
          </div>
          <div className="ref-actions" style={{ marginTop: 10 }}>
            <button className="btn small ghost" type="button" onClick={onReset}>
              恢复本练习初始条件
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
