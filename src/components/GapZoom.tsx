import { useMemo } from 'react';
import type { Point, RouteModel } from '../types';
import { fmtSigned } from '../lib/geometry';

interface ZPt {
  x: number;
  y: number;
}

/**
 * 闭合差放大图：以“手记终点 E → 指定闭合点 T”为中心自动取景，
 * 把主图上只有几米甚至不到一米的差值放大，配合 Δx/Δy 分量线。
 * 标签按分量方向放到折线外侧，避免与箭头和标记互相压盖。
 * 记录截断时 E 是“当前可确定终点”，图上会用说明文字标明。
 */
export default function GapZoom({ model, target }: { model: RouteModel; target: Point }) {
  const geom = useMemo(() => {
    const E0 = model.endpoint;
    if (!E0 || !model.residual) return null;
    const T0 = target;
    const Q0: Point = { x: T0.x, y: E0.y };

    const W = 380;
    const H = 236;
    // 让较长的分量腿约占 120px，短腿也按同一比例放大（保持几何形状）
    const span = Math.max(Math.abs(T0.x - E0.x), Math.abs(T0.y - E0.y), 0.8);
    const scale = 122 / span;
    const cx = (E0.x + T0.x + Q0.x) / 3;
    const cy = (E0.y + T0.y + Q0.y) / 3;
    const px = (p: Point): ZPt => ({
      x: W / 2 + (p.x - cx) * scale,
      y: H / 2 - (p.y - cy) * scale,
    });

    return { E: px(E0), T: px(T0), Q: px(Q0), W, H };
  }, [model, target]);

  if (!geom) {
    return (
      <div className="banner banner-info" style={{ marginTop: 10 }}>
        <span className="banner-ico">○</span>
        <span>起点信息不足，无法绘制闭合差放大图。</span>
      </div>
    );
  }

  const { E, T, Q, W, H } = geom;
  const r = model.residual!;
  const mag = model.residualMagnitude ?? 0;
  const closed = mag < 1e-7;

  // 水平腿 E-Q 的外侧（背离 T 的一侧）放 Δx
  const dxBelow = T.y < Q.y; // T 在水平腿上方 → 外侧是下方
  const dxLabel: ZPt = { x: (E.x + Q.x) / 2, y: (E.y + Q.y) / 2 + (dxBelow ? 21 : -11) };
  // 竖直腿 Q-T 的外侧（背离 E 的一侧）放 Δy
  const dyLeft = E.x > Q.x; // E 在竖直腿右侧 → 外侧是左方
  const dyLabel: ZPt = {
    x: (Q.x + T.x) / 2 + (dyLeft ? -12 : 12),
    y: (Q.y + T.y) / 2 + 4,
  };
  const dyAnchor = dyLeft ? 'end' : 'start';
  // E 标签放到 E 背离 Q 的一侧
  const eRight = E.x >= Q.x;
  const eLabel: ZPt = { x: E.x + (eRight ? 12 : -12), y: E.y + 5 };
  const eAnchor = eRight ? 'start' : 'end';
  // T 标签放到 T 背离 Q 的一侧
  const tAbove = T.y <= Q.y;
  const tLabel: ZPt = { x: T.x, y: T.y + (tAbove ? -13 : 22) };

  return (
    <div style={{ marginTop: 12 }}>
      <div className="section-label" style={{ marginBottom: 6 }}>
        差值放大视图
        <span className="hint">自动取景 · 分量与主图同色</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 'auto', display: 'block', borderRadius: 10, border: '1px solid var(--grid)', background: 'var(--map-surface)' }}
        role="img"
        aria-label="闭合差放大图"
      >
        <defs>
          <marker id="zoom-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M0,0 L10,5 L0,10 z" fill="var(--red)" />
          </marker>
        </defs>

        {/* 分量折线 E-Q-T */}
        <line x1={E.x} y1={E.y} x2={Q.x} y2={Q.y} stroke="var(--red)" strokeWidth={2} strokeDasharray="6 5" opacity={0.75} />
        <line x1={Q.x} y1={Q.y} x2={T.x} y2={T.y} stroke="var(--red)" strokeWidth={2} strokeDasharray="6 5" opacity={0.75} />
        {/* 主差值箭头 */}
        <line x1={E.x} y1={E.y} x2={T.x} y2={T.y} stroke="var(--red)" strokeWidth={3} markerEnd={closed ? undefined : 'url(#zoom-arrow)'} />

        {/* 分量标签（折线外侧） */}
        {Math.abs(r.dx) > 1e-7 && (
          <text x={dxLabel.x} y={dxLabel.y} textAnchor="middle" className="svg-label red small">
            Δx {fmtSigned(r.dx)} m
          </text>
        )}
        {Math.abs(r.dy) > 1e-7 && (
          <text x={dyLabel.x} y={dyLabel.y} textAnchor={dyAnchor} className="svg-label red small">
            Δy {fmtSigned(r.dy)} m
          </text>
        )}

        {/* Q 直角拐点 */}
        <circle cx={Q.x} cy={Q.y} r={2.8} fill="var(--red)" />

        {/* E 实际终点 */}
        <circle cx={E.x} cy={E.y} r={7} fill="var(--card)" stroke="var(--red)" strokeWidth={3} />
        <text x={eLabel.x} y={eLabel.y} textAnchor={eAnchor} className="svg-label red">
          实际终点 E
        </text>

        {/* T 指定闭合点 */}
        <polygon points={`${T.x},${T.y - 8} ${T.x + 8},${T.y} ${T.x},${T.y + 8} ${T.x - 8},${T.y}`} fill="var(--ink)" stroke="var(--card)" strokeWidth={2} />
        <text x={tLabel.x} y={tLabel.y} textAnchor="middle" className="svg-label" style={{ fill: 'var(--ink)' }}>
          指定闭合点 B
        </text>

        {closed && (
          <text x={W / 2} y={H - 10} textAnchor="middle" className="svg-label" style={{ fill: 'var(--good)' }}>
            两点重合，已合拢
          </text>
        )}
      </svg>
      <div className="method-note">
        {model.allComplete
          ? '红色箭头从手记实际终点指向指定闭合点；水平、竖直虚线即两个坐标方向的差值分量，数值与右侧读数一致。'
          : '记录存在缺段：图中 E 是最后一个可确定的路径终点，它到基点的距离包含未录部分，不能当作最终闭合差。'}
      </div>
    </div>
  );
}
