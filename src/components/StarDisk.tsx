import { useId } from "react";
import {
  coveredFraction,
  formatNumber,
  formatPercent,
  getGeometry,
  planetX,
  statusShort,
  type FrozenRef,
  type SceneParams,
} from "../lib/transit.ts";

const PAD = 26;
const LEGEND_H = 34;

/** 纵向视野 星心上方 1.1 R*、下方 1.95 R*，横向 ±1.85 R*，等比例，b 与 r 可直接目测比较。 */
const VIEW_TOP = 1.1;
const VIEW_SPAN_Y = 3.05;
const VIEW_SPAN_X = 3.7;
const PLOT_TOP = 30;

interface Props {
  params: SceneParams;
  t: number;
  width: number;
  refInfo: { ref: FrozenRef; shift: number } | null;
}

export default function StarDisk({ params, t, width, refInfo }: Props) {
  const uid = useId().replace(/[:]/g, "");
  const W = Math.max(300, width || 560);
  const scale = (W - 2 * PAD) / VIEW_SPAN_X;
  const plotTop = PLOT_TOP;
  const plotH = VIEW_SPAN_Y * scale;
  const H = Math.round(plotTop + plotH + LEGEND_H + 6);
  const cx = W / 2;
  const cy = plotTop + VIEW_TOP * scale;

  const g = getGeometry(params);
  const px = planetX(params, t);
  const x0 = planetX(params, -3);
  const x1 = planetX(params, 3);

  const d = Math.hypot(px, params.b);
  const covered = coveredFraction(d, params.r);

  const planetCx = cx + px * scale;
  const planetCy = cy + params.b * scale;
  const rPx = params.r * scale;

  const starLeft = cx - scale;
  const starRight = cx + scale;
  const trackY = planetCy;
  const trackInView = trackY > plotTop - 10 && trackY < H - LEGEND_H + 4;
  const leftEdge = Math.max(PAD, starLeft);
  const rightEdge = Math.min(W - PAD, starRight);

  const planetVisible =
    planetCx + rPx > -40 &&
    planetCx - rPx < W + 40 &&
    planetCy + rPx > plotTop - 30 &&
    planetCy - rPx < H - LEGEND_H + 30;

  const overlay = refInfo
    ? (() => {
        const p = refInfo.ref.params;
        const yPx = cy + p.b * scale;
        const tStart = -3 + refInfo.shift;
        const tEnd = 3 + refInfo.shift;
        const xa = cx + p.v * (tStart - p.t0) * scale;
        const xb = cx + p.v * (tEnd - p.t0) * scale;
        return {
          y: yPx,
          visible: yPx > plotTop - 6 && yPx < H - LEGEND_H + 6,
          x1: Math.max(leftEdge, Math.min(xa, xb)),
          x2: Math.min(rightEdge, Math.max(xa, xb)),
          ghostX: cx + p.v * (t - refInfo.shift - p.t0) * scale,
          rPx: p.r * scale,
        };
      })()
    : null;

  const events = g.contacts.filter(
    (c) => c.exists && c.inWindow && Number.isFinite(c.time),
  );

  const missText =
    g.status === "miss" &&
    Math.min(Math.hypot(x0, params.b), Math.hypot(x1, params.b)) > 1 + params.r;

  const footY = H - 10.5;

  return (
    <svg
      className="star-svg"
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      role="img"
      aria-label={`星面示意：行星${statusShort(g)}，当前遮挡 ${formatPercent(covered, 2)}，亮度 ${formatNumber(1 - covered, 4)}。`}
    >
      <defs>
        <clipPath id={`${uid}-star`}>
          <circle cx={cx} cy={cy} r={scale} />
        </clipPath>
      </defs>

      {/* 星面 */}
      <circle
        cx={cx}
        cy={cy}
        r={scale}
        fill="var(--star-fill)"
        stroke="var(--star-rim)"
        strokeWidth={1.5}
      />

      {/* 星面内部参考：半半径圆与水平直径 */}
      <g stroke="var(--star-rim)" strokeWidth={1} opacity={0.55} fill="none">
        <circle cx={cx} cy={cy} r={scale / 2} strokeDasharray="3 5" />
        <line x1={starLeft} x2={starRight} y1={cy} y2={cy} strokeDasharray="3 5" />
      </g>
      <circle cx={cx} cy={cy} r={2.2} fill="var(--star-rim)" />

      {/* 参照轨迹（虚线，压在轨迹与星面之下） */}
      {overlay && overlay.visible && (
        <line
          x1={overlay.x1}
          x2={overlay.x2}
          y1={overlay.y}
          y2={overlay.y}
          stroke="var(--series-3)"
          strokeWidth={1.5}
          strokeDasharray="5 4"
        />
      )}

      {/* 理想轨迹：这条线的几何位置不随时刻改变 */}
      {trackInView && (
        <g>
          <line
            x1={leftEdge}
            x2={rightEdge}
            y1={trackY}
            y2={trackY}
            stroke="var(--muted)"
            strokeWidth={1}
            strokeDasharray="2 5"
            opacity={0.85}
          />
          <polygon
            points={`${rightEdge - 9},${trackY - 4} ${rightEdge},${trackY} ${rightEdge - 9},${trackY + 4}`}
            fill="var(--muted)"
            opacity={0.85}
          />
        </g>
      )}

      {/* 行星：留在星面外的部分深色，进入星面的部分蓝色 */}
      {planetVisible && (
        <g>
          <circle
            cx={planetCx}
            cy={planetCy}
            r={Math.max(0.5, rPx)}
            fill="var(--planet-fill)"
          />
          <g clipPath={`url(#${uid}-star)`}>
            <circle
              cx={planetCx}
              cy={planetCy}
              r={Math.max(0.5, rPx)}
              fill="var(--series-1)"
              opacity={0.9}
            />
          </g>
          <circle
            cx={planetCx}
            cy={planetCy}
            r={Math.max(0.5, rPx)}
            fill="none"
            stroke="var(--planet-rim)"
            strokeWidth={1.5}
            opacity={0.9}
          />
        </g>
      )}

      {/* 参照行星（虚线轮廓），画在实心行星之后，几何相同也看得见 */}
      {overlay &&
        overlay.visible &&
        overlay.ghostX > leftEdge - overlay.rPx &&
        overlay.ghostX < rightEdge + overlay.rPx && (
          <circle
            cx={overlay.ghostX}
            cy={overlay.y}
            r={overlay.rPx}
            fill="none"
            stroke="var(--series-3)"
            strokeWidth={1.5}
            strokeDasharray="4 4"
          />
        )}

      {/* 当前时刻的行星中心竖线，便于和曲线游标对应 */}
      {planetVisible && (
        <line
          x1={planetCx}
          x2={planetCx}
          y1={plotTop}
          y2={H - LEGEND_H}
          stroke="var(--muted)"
          strokeWidth={1}
          opacity={0.28}
          pointerEvents="none"
        />
      )}

      {/* 可确定的接触时刻在轨迹上的刻线 */}
      {trackInView &&
        events.map((c) => {
          const ex = cx + params.v * (c.time - params.t0) * scale;
          if (ex < leftEdge || ex > rightEdge) return null;
          if (g.tangency === "external" && c.key === "t4") return null;
          return (
            <line
              key={c.key}
              x1={ex}
              x2={ex}
              y1={trackY - 6}
              y2={trackY + 6}
              stroke="var(--text-secondary)"
              strokeWidth={1.5}
            />
          );
        })}

      {g.status === "grazing" && g.tangency !== "external" && (
        <text x={PAD} y={plotTop - 10} fill="var(--text-secondary)" fontSize={11}>
          行星有一部分始终在星面外 — 遮住的只是边缘一小片
        </text>
      )}
      {g.tangency === "external" && (
        <text x={PAD} y={plotTop - 10} fill="var(--text-secondary)" fontSize={11}>
          恰好相切：只在一个点相触，遮挡面积为零
        </text>
      )}
      {missText && (
        <text x={PAD} y={plotTop - 10} fill="var(--text-secondary)" fontSize={11}>
          轨道整段都在星面外：亮度始终为 1
        </text>
      )}

      {/* 底部图例与几何读数 */}
      <g>
        <line
          x1={PAD}
          x2={W - PAD}
          y1={H - LEGEND_H + 2}
          y2={H - LEGEND_H + 2}
          stroke="var(--border)"
          strokeWidth={1}
        />
        <rect
          x={PAD}
          y={H - 20}
          width={11}
          height={11}
          rx={5.5}
          fill="var(--series-1)"
        />
        <text x={PAD + 17} y={footY} fill="var(--text-secondary)" fontSize={10.5}>
          进入星面的部分
        </text>
        <rect
          x={PAD + 105}
          y={H - 20}
          width={11}
          height={11}
          rx={5.5}
          fill="var(--planet-fill)"
        />
        <text x={PAD + 122} y={footY} fill="var(--text-secondary)" fontSize={10.5}>
          留在星面外
        </text>
        <text
          x={W - PAD}
          y={footY}
          textAnchor="end"
          fill="var(--text-secondary)"
          fontSize={10.5}
          style={{ fontVariantNumeric: "tabular-nums" }}
        >
          r {formatNumber(params.r, 2)} · b {formatNumber(params.b, 2)} · d{" "}
          {formatNumber(d, 2)} R*
        </text>
      </g>
    </svg>
  );
}
