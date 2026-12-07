import { useMemo, useRef, useState } from "react";
import {
  TIME_HALF,
  evaluateSampling,
  fluxAt,
  formatNumber,
  formatTime,
  getGeometry,
  statusShort,
  type AlignMode,
  type FrozenRef,
  type Geometry,
  type SceneParams,
} from "../lib/transit.ts";

const HEIGHT = 376;
const M = { l: 70, r: 30, t: 26, b: 48 };
const DEPTH_STEPS = [0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];

function niceCeil(value: number): number {
  const v = Math.max(0.02, value);
  for (const s of DEPTH_STEPS) if (s >= v) return s;
  return 100;
}

function tickStep(axis: number): number {
  let best = DEPTH_STEPS[DEPTH_STEPS.length - 1];
  let bestCount = Infinity;
  for (const s of DEPTH_STEPS) {
    const count = Math.floor(axis / s + 1e-9);
    if (count >= 3 && count <= 6) return s;
    if (count > 6 && count < bestCount) {
      best = s;
      bestCount = count;
    }
  }
  return best;
}

function ticksUpTo(axis: number): number[] {
  const step = tickStep(axis);
  const out: number[] = [];
  for (let x = 0; x <= axis + 1e-9; x += step) {
    out.push(Number(x.toFixed(6)));
  }
  return out;
}

function formatTick(value: number, step: number): string {
  if (step < 0.01) return value.toFixed(3);
  if (step < 0.1) return value.toFixed(2);
  if (step < 1) return value.toFixed(1);
  return value.toFixed(0);
}

interface Props {
  params: SceneParams;
  n: number;
  ref: FrozenRef | null;
  align: AlignMode;
  t: number;
  onTimeChange: (t: number) => void;
  width: number;
}

interface HoverState {
  x: number;
  t: number;
}

export default function LightCurve({ params, n, ref, align, t, onTimeChange, width }: Props) {
  const W = Math.max(340, width || 880);
  const plotW = W - M.l - M.r;
  const plotH = HEIGHT - M.t - M.b;
  const svgRef = useRef<SVGSVGElement>(null);
  const draggingRef = useRef(false);
  const [hover, setHover] = useState<HoverState | null>(null);

  const geometry = useMemo(() => getGeometry(params), [params]);
  const timeShift = align === "midpoint" && ref ? params.t0 - ref.params.t0 : 0;
  const refGeometry = useMemo(
    () => (ref ? getGeometry(ref.params) : null),
    [ref],
  );
  const sampling = useMemo(() => evaluateSampling(params, n), [params, n]);

  const dMaxPp = Math.max(
    geometry.maxCovered * 100,
    refGeometry ? refGeometry.maxCovered * 100 : 0,
  );
  const axisPp = niceCeil(dMaxPp * 1.28);

  const xScale = (time: number) => M.l + ((time + TIME_HALF) / (2 * TIME_HALF)) * plotW;
  const xInvert = (px: number) =>
    -TIME_HALF + ((px - M.l) / plotW) * 2 * TIME_HALF;
  const yScale = (flux: number) => M.t + ((1 - flux) * 100) / axisPp * plotH;

  const samples = sampling.samples;
  const sampleSpacingPx = samples.length > 1 ? plotW / (samples.length - 1) : plotW;

  const curvePath = useMemo(() => {
    const count = Math.max(420, Math.round(plotW * 1.6));
    const pts: string[] = [];
    for (let i = 0; i <= count; i += 1) {
      const time = -TIME_HALF + (2 * TIME_HALF * i) / count;
      const x = xScale(time).toFixed(2);
      const y = yScale(fluxAt(params, time)).toFixed(2);
      pts.push(`${i === 0 ? "M" : "L"}${x},${y}`);
    }
    return pts.join(" ");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params, plotW, axisPp]);

  const curveArea = `${curvePath} L${(M.l + plotW).toFixed(2)},${M.t} L${M.l},${M.t} Z`;

  const refPath = useMemo(() => {
    if (!ref) return "";
    const count = Math.max(360, Math.round(plotW * 1.4));
    const pts: string[] = [];
    for (let i = 0; i <= count; i += 1) {
      const own = -TIME_HALF + (2 * TIME_HALF * i) / count;
      const plotted = own + timeShift;
      if (plotted < -TIME_HALF - 0.01 || plotted > TIME_HALF + 0.01) continue;
      const x = xScale(plotted).toFixed(2);
      const y = yScale(fluxAt(ref.params, own)).toFixed(2);
      pts.push(`${pts.length === 0 ? "M" : "L"}${x},${y}`);
    }
    return pts.join(" ");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, timeShift, plotW, axisPp]);

  const contactMarks = useMemo(() => {
    const seen = new Map<string, { time: number; label: string }>();
    for (const c of geometry.contacts) {
      if (!c.exists || !c.inWindow || !Number.isFinite(c.time)) continue;
      if (c.time < -TIME_HALF || c.time > TIME_HALF) continue;
      const key = c.time.toFixed(4);
      const existing = seen.get(key);
      if (existing) {
        if (existing.label !== "初触 = 末触" && c.label !== "末触" && c.label !== "始出") {
          existing.label = `${existing.label} / ${c.label}`;
        }
        continue;
      }
      seen.set(key, { time: c.time, label: c.label });
    }
    return [...seen.values()].sort((a, b) => a.time - b.time);
  }, [geometry]);

  const contactGroups = useMemo(() => {
    const groups: { x: number; label: string }[] = [];
    for (const c of contactMarks) {
      const x = xScale(c.time);
      const last = groups[groups.length - 1];
      if (last && x - last.x < 62) {
        if (!last.label.includes(c.label)) last.label = `${last.label} · ${c.label}`;
      } else {
        groups.push({ x, label: c.label });
      }
    }
    return groups;
  }, [contactMarks]);

  const deepestSample = sampling.deepest;
  const dxSample = xScale(deepestSample.t);
  const dySample = yScale(deepestSample.flux);
  const showMissed = sampling.missedDepthPp >= 0.05;
  const flatSurface = geometry.maxCovered < 1e-9;

  const curX = xScale(t);
  const curY = yScale(fluxAt(params, t));
  const dxGeo = xScale(params.t0);
  const dyGeo = yScale(sampling.deepestGeometric.flux);
  const refDeepestFlux = refGeometry ? 1 - refGeometry.maxCovered : null;
  const refDeepestX = ref ? xScale(ref.params.t0 + timeShift) : 0;
  const refDeepestY = refDeepestFlux !== null ? yScale(refDeepestFlux) : 0;
  // 最深、漏掉差值、参照最深三个标签互相避让，避免叠字。
  const deepestLabel = {
    x: Math.min(Math.max(dxGeo, M.l + 34), M.l + plotW - 34),
    y: Math.min(dyGeo + 27, M.t + plotH - 6),
  };
  const bracketRight = Math.min(dxSample + 12, M.l + plotW - 20);
  const missedLabel = {
    x: Math.max(bracketRight - 8, M.l + 46),
    y: Math.min((dySample + dyGeo) / 2 - 6, M.t + plotH - 8),
  };
  // 参照最深的标签默认放在上方；若与“漏掉”括号或最深标签在同一高度且横坐标接近，
  // 就下移到最低处再往下，避免叠字。
  const refLabel = {
    x: Math.min(Math.max(refDeepestX + 9, M.l + 4), M.l + plotW - 86),
    y: refDeepestY - 10,
  };
  const refLabelNearDeepest =
    Math.abs(refLabel.x - deepestLabel.x) < 96 &&
    Math.abs(refLabel.y - deepestLabel.y) < 15;
  if (refLabelNearDeepest) {
    refLabel.y = Math.min(refDeepestY + 20, M.t + plotH - 6);
  }
  // 参照与当前的最深点几乎重合时，不再重复画参照标记和标签。
  const refDeepestCoincides =
    ref !== null &&
    Math.abs(refDeepestX - dxGeo) < 4 &&
    Math.abs(refDeepestY - dyGeo) < 2;
  if (
    ref &&
    Math.abs(refLabel.x - deepestLabel.x) < 96 &&
    Math.abs(refLabel.y - deepestLabel.y) < 16
  ) {
    refLabel.y = Math.max(M.t + 10, deepestLabel.y - 30);
  }


  function applyPointer(clientX: number): number {
    const el = svgRef.current;
    if (!el) return t;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0) return t;
    const px = (clientX - rect.left) / rect.width * W;
    const time = xInvert(px);
    return Math.min(TIME_HALF, Math.max(-TIME_HALF, time));
  }

  function onPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    const time = applyPointer(e.clientX);
    const px = xScale(time);
    setHover({ x: px, t: time });
    if (draggingRef.current) onTimeChange(time);
  }

  function onPointerDown(e: React.PointerEvent<SVGSVGElement>) {
    draggingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    onTimeChange(applyPointer(e.clientX));
  }

  function onPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function onKeyDown(e: React.KeyboardEvent<SVGSVGElement>) {
    const step = e.shiftKey ? 0.01 : 0.05;
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      onTimeChange(Math.max(-TIME_HALF, t - step));
    } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      onTimeChange(Math.min(TIME_HALF, t + step));
    } else if (e.key === "Home") {
      e.preventDefault();
      onTimeChange(params.t0);
    } else if (e.key === "End") {
      e.preventDefault();
      onTimeChange(geometry.firstContact ?? params.t0);
    }
  }

  const hoverX = hover ? xScale(hover.t) : 0;
  const tickTimes = [];
  for (let time = -TIME_HALF; time <= TIME_HALF + 1e-9; time += 1) tickTimes.push(time);

  const axisTicks = ticksUpTo(axisPp);
  const tickStepSize = axisTicks.length > 1 ? axisTicks[1] - axisTicks[0] : axisPp;

  const refTooltipFlux = ref
    ? fluxAt(ref.params, Math.min(TIME_HALF, Math.max(-TIME_HALF, hover?.t ? hover.t - timeShift : t - timeShift)))
    : null;
  const curTooltipFlux = hover ? fluxAt(params, hover.t) : 0;

  return (
    <div className="chart-stack">
      <svg
        ref={svgRef}
        className="chart-svg"
        viewBox={`0 0 ${W} ${HEIGHT}`}
        width={W}
        height={HEIGHT}
        role="img"
        aria-label={`光度曲线。行星半径 ${formatNumber(params.r)}，最近距离 ${formatNumber(params.b)}，判定：${statusShort(geometry)}。可用左右方向键沿时间移动。`}
        tabIndex={0}
        onPointerMove={onPointerMove}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => {
          if (!draggingRef.current) setHover(null);
        }}
        onKeyDown={onKeyDown}
        style={{ cursor: draggingRef.current ? "grabbing" : "crosshair" }}
      >
        <defs>
          <clipPath id="lc-plot">
            <rect x={M.l} y={M.t} width={plotW} height={plotH} />
          </clipPath>
        </defs>

        <text
          x={15}
          y={M.t + plotH / 2}
          fill="var(--muted)"
          fontSize={10.5}
          textAnchor="middle"
          transform={`rotate(-90 15 ${M.t + plotH / 2})`}
        >
          亮度下降（百分点）
        </text>

        {axisTicks.map((d) => (
          <g key={`y-${d}`}>
            <line
              x1={M.l}
              x2={M.l + plotW}
              y1={yScale(1 - d / 100)}
              y2={yScale(1 - d / 100)}
              stroke={d === 0 ? "var(--axis)" : "var(--grid)"}
              strokeWidth={d === 0 ? 1 : 1}
            />
            <text
              x={M.l - 8}
              y={yScale(1 - d / 100) + 3.5}
              textAnchor="end"
              fill="var(--muted)"
              fontSize={11}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {formatTick(d, tickStepSize)}
            </text>
          </g>
        ))}
        <text x={M.l - 8} y={M.t - 10} textAnchor="end" fill="var(--muted)" fontSize={10.5}>
          pp
        </text>

        {tickTimes.map((time) => (
          <g key={`x-${time}`}>
            <line
              x1={xScale(time)}
              x2={xScale(time)}
              y1={M.t}
              y2={M.t + plotH}
              stroke="var(--grid)"
              strokeWidth={1}
            />
            <text
              x={xScale(time)}
              y={M.t + plotH + 17}
              textAnchor="middle"
              fill="var(--muted)"
              fontSize={11}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {time === 0 ? "0" : formatNumber(time, 1)}
            </text>
          </g>
        ))}
        <text
          x={M.l + plotW}
          y={HEIGHT - 6}
          textAnchor="end"
          fill="var(--muted)"
          fontSize={11}
        >
          时间 t
        </text>

        <path d={curveArea} fill="var(--series-1-wash)" clipPath="url(#lc-plot)" />

        <path
          d={curvePath}
          fill="none"
          stroke="var(--series-1)"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          clipPath="url(#lc-plot)"
        />

        {/* 参照画在当前曲线之上：几何完全相同时，虚线仍能被看见 */}
        {ref && (
          <path
            d={refPath}
            fill="none"
            stroke="var(--series-3)"
            strokeWidth={2}
            strokeDasharray="7 5"
            strokeLinecap="round"
            clipPath="url(#lc-plot)"
          />
        )}

        {contactGroups.map((g, i) => (
          <g key={`contact-${i}`}>
            {contactMarks.map((c, j) => (
              <line
                key={`c-line-${i}-${j}`}
                x1={xScale(c.time)}
                x2={xScale(c.time)}
                y1={M.t}
                y2={M.t + plotH}
                stroke="var(--axis)"
                strokeWidth={1}
                opacity={0.16}
              />
            ))}
            <line
              x1={g.x}
              x2={g.x}
              y1={M.t}
              y2={M.t + 13}
              stroke="var(--text-secondary)"
              strokeWidth={1.5}
            />
            <rect
              x={g.x - 1}
              y={M.t}
              width={2}
              height={13}
              fill="var(--text-secondary)"
            />
            <text
              x={Math.min(Math.max(g.x, M.l + 24), M.l + plotW - 24)}
              y={M.t - 7}
              textAnchor="middle"
              fill="var(--text-secondary)"
              fontSize={10.5}
            >
              {g.label}
            </text>
          </g>
        ))}

        {samples.map((p, i) => (
          <circle
            key={`s-${i}`}
            cx={xScale(p.t)}
            cy={yScale(p.flux)}
            r={sampleSpacingPx >= 10 ? 3.4 : 2.2}
            fill="var(--series-1)"
            stroke="var(--surface-1)"
            strokeWidth={sampleSpacingPx >= 10 ? 1.5 : 1}
          />
        ))}

        {ref && refGeometry && !refDeepestCoincides && (
          <g opacity={0.8}>
            <circle
              cx={refDeepestX}
              cy={refDeepestY}
              r={3.6}
              fill="var(--series-3)"
              stroke="var(--surface-1)"
              strokeWidth={1.5}
            />
            <text
              x={refLabel.x}
              y={refLabel.y}
              fill="var(--text-secondary)"
              fontSize={10.5}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              参照最深 {formatNumber((1 - refDeepestFlux!) * 100, 2)} pp
            </text>
          </g>
        )}

        {showMissed && (
          <g>
            <line
              x1={bracketRight - 2}
              x2={bracketRight - 2}
              y1={Math.min(dySample, dyGeo)}
              y2={Math.max(dySample, dyGeo)}
              stroke="var(--text-secondary)"
              strokeWidth={1.25}
            />
            <line
              x1={bracketRight - 6}
              x2={bracketRight + 2}
              y1={dySample}
              y2={dySample}
              stroke="var(--text-secondary)"
              strokeWidth={1.25}
            />
            <line
              x1={bracketRight - 6}
              x2={bracketRight + 2}
              y1={dyGeo}
              y2={dyGeo}
              stroke="var(--text-secondary)"
              strokeWidth={1.25}
            />

            <text
              x={missedLabel.x}
              y={missedLabel.y}
              textAnchor="end"
              fill="var(--text-secondary)"
              fontSize={10.5}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              漏掉 {formatNumber(sampling.missedDepthPp, 2)} pp
            </text>
          </g>
        )}

        {showMissed && (
          <circle
            cx={dxGeo}
            cy={dyGeo}
            r={5}
            fill="none"
            stroke="var(--series-1)"
            strokeWidth={1.6}
          />
        )}
        {showMissed && Math.abs(dxSample - dxGeo) > 2.5 && (
          <circle
            cx={dxSample}
            cy={dySample}
            r={4.4}
            fill="var(--series-2)"
            stroke="var(--surface-1)"
            strokeWidth={2}
          />
        )}

        {!flatSurface && (
          <g>
            <line
              x1={dxGeo}
              x2={dxGeo}
              y1={dyGeo + 8}
              y2={dyGeo + 15}
              stroke="var(--text-secondary)"
              strokeWidth={1}
            />
            <text
              x={deepestLabel.x}
              y={Math.min(deepestLabel.y, M.t + plotH - 4)}
              textAnchor="middle"
              fill="var(--text-secondary)"
              fontSize={10.5}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              最深 {formatNumber(geometry.maxCovered * 100, 2)} pp
            </text>
          </g>
        )}

        {hover && (
          <line
            x1={hoverX}
            x2={hoverX}
            y1={M.t}
            y2={M.t + plotH}
            stroke="var(--muted)"
            strokeWidth={1}
            opacity={0.6}
            pointerEvents="none"
          />
        )}

        <line
          x1={curX}
          x2={curX}
          y1={M.t}
          y2={M.t + plotH}
          stroke="var(--cursor)"
          strokeWidth={1.5}
          pointerEvents="none"
        />
        <circle
          cx={curX}
          cy={Math.min(Math.max(curY, M.t), M.t + plotH)}
          r={5}
          fill="var(--series-1)"
          stroke="var(--surface-1)"
          strokeWidth={2}
          pointerEvents="none"
        />
        <text
          x={Math.min(Math.max(curX, M.l + 34), M.l + plotW - 34)}
          y={M.t + plotH + 32}
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize={10.5}
          fontWeight={560}
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          当前 t {formatTime(t, 2)}
        </text>
      </svg>

      {hover && (
        <div
          className="tooltip"
          style={{
            left: `${Math.min(Math.max(hover.x + 16, 10), W - 190)}px`,
            top: "8px",
          }}
        >
          <div className="tt-time">t = {formatTime(hover.t, 3)}</div>
          <div className="tt-row">
            <span className="k">
              <span
                className="line-key"
                style={{ background: "var(--series-1)" }}
              />
              当前
            </span>
            <span className="v">
              {formatNumber(curTooltipFlux, 4)}
            </span>
          </div>
          <div className="tt-row">
            <span className="k">亮度下降</span>
            <span className="v">
              {formatNumber((1 - curTooltipFlux) * 100, 2)} pp
            </span>
          </div>
          <div className="tt-row">
            <span className="k">遮挡比例</span>
            <span className="v">
              {formatNumber((1 - curTooltipFlux) * 100, 2)}%
            </span>
          </div>
          {ref && refGeometry && refTooltipFlux !== null && (
            <div className="tt-row">
              <span className="k">
                <span
                  className="line-key"
                  style={{ background: "var(--series-3)" }}
                />
                参照
              </span>
              <span className="v">{formatNumber(refTooltipFlux, 4)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChartLegend({
  hasRef,
  hasContact,
}: {
  hasRef: boolean;
  hasContact: boolean;
}) {
  return (
    <div className="legend" aria-label="图例">
      <span className="legend-item">
        <span className="line-key" style={{ background: "var(--series-1)" }} />
        当前曲线
      </span>
      <span className="legend-item">
        <span
          className="legend-dot"
          style={{ background: "var(--series-1)", color: "var(--series-1)" }}
        />
        采样点
      </span>
      <span className="legend-item">
        <span
          className="legend-dot"
          style={{ background: "var(--series-2)", color: "var(--series-2)" }}
        />
        采样最深
      </span>
      <span className="legend-item">
        <span
          style={{
            display: "inline-block",
            width: 9,
            height: 9,
            borderRadius: "50%",
            border: "1.6px solid var(--series-1)",
            background: "transparent",
          }}
        />
        几何最深
      </span>
      {hasContact && (
        <span className="legend-item">
          <span className="line-key tall" style={{ background: "var(--text-secondary)" }} />
          接触时刻
        </span>
      )}
      {hasRef && (
        <span className="legend-item">
          <span
            className="line-key"
            style={{
              background:
                "repeating-linear-gradient(90deg, var(--series-3) 0 5px, transparent 5px 8px)",
            }}
          />
          冻结参照
        </span>
      )}
    </div>
  );
}

export type { Geometry };
