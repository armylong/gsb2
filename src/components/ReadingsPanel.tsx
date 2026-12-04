import type { Analysis, LegId } from '../physics/types';
import { fmt } from '../physics/geometry';
import { COLORS } from './controls';

function directionText(tiltDeg: number): string {
  const a = Math.abs(tiltDeg);
  if (a < 0.5) return '竖直向上';
  const side = tiltDeg > 0 ? '右上' : '左上';
  return `${side} ${a.toFixed(1)}°（与竖直向上夹角）`;
}

const VERDICT_TITLE: Record<Analysis['verdict'], string> = {
  balanced: '平衡：框子能停在当前角度',
  marginal: '接近平衡：再微调角度或点「重新找平」',
  unbalanced: '不平衡：框子不能停在当前角度',
  invalid: '配置失效：平衡读数已作废',
};

export interface ReadingsPanelProps {
  analysis: Analysis;
  weight: number;
  selectedLeg: LegId | null;
  onSelectLeg: (id: LegId | null) => void;
}

export default function ReadingsPanel({ analysis, weight, selectedLeg, onSelectLeg }: ReadingsPanelProps) {
  const totalVertical = analysis.pivots.reduce((s, p) => s + p.vertical, 0);
  const totalHorizontal = analysis.pivots.reduce((s, p) => s + p.horizontal, 0);

  return (
    <section className="card readings-card" aria-label="受力读数">
      <h2>
        受力读数
        <span className="tag">点图中线 / 点卡片互相对应</span>
      </h2>

      <div className={`verdict-banner ${analysis.verdict}`} role="status">
        <strong>{VERDICT_TITLE[analysis.verdict]}</strong>
        {analysis.verdict === 'balanced' && (
          <>
            关于重心的合力矩 M_G = {analysis.torque.toExponential(1)} F·u ≈ 0；
            支点竖向负担合计 {fmt(totalVertical, 2)} F = 框重 W={fmt(weight, 1)} F。
          </>
        )}
        {analysis.verdict !== 'balanced' && analysis.reasons.length > 0 && (
          <ul className="reason-list">
            {analysis.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="leg-cards">
        {(['L', 'R'] as LegId[]).map((id) => {
          const leg = analysis.legs[id];
          const color = id === 'L' ? COLORS.legL : COLORS.legR;
          const selected = selectedLeg === id;
          const showTension = analysis.readingsValid && leg.engaged && leg.tension !== null;
          const statusCls = !leg.engaged ? 'short' : analysis.readingsValid ? 'taut' : 'dead';
          const statusText = !leg.engaged
            ? `未绷 · 缺 ${leg.gap.toFixed(1)}u`
            : analysis.readingsValid
              ? leg.surplus > 0.05
                ? `绷直 · 余量 +${leg.surplus.toFixed(1)}u`
                : '绷直'
              : '读数失效';
          return (
            <div
              key={id}
              className={`leg-card${selected ? ' selected' : ''}`}
              data-leg={id}
              role="button"
              tabIndex={0}
              aria-pressed={selected}
              onClick={() => onSelectLeg(selected ? null : id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectLeg(selected ? null : id);
                }
              }}
            >
              <div className="leg-head">
                <span className="leg-dot" style={{ background: color }} />
                {id === 'L' ? '左段线 A→支点' : '右段线 B→支点'}
                <span className={`status-chip ${statusCls}`}>{statusText}</span>
              </div>
              <div className="read-dir">
                <span className="arrow" style={{ color }} aria-hidden>
                  ➤
                </span>
                {directionText(leg.tiltFromUpDeg)}
              </div>
              <div className="read-row">
                <span>跨距 d / 线长 ℓ</span>
                <b>
                  {fmt(leg.span, 2)} / {fmt(leg.length, 2)} u
                </b>
              </div>
              <div className="read-row">
                <span>段内张力 T</span>
                <b style={{ color: showTension ? color : undefined }}>
                  {showTension ? `${fmt(leg.tension, 3)} F` : analysis.readingsValid ? '—（未联立）' : '已作废'}
                </b>
              </div>
              {showTension && leg.forceOnFrame && (
                <div className="read-row" title="对画框的拉力分量；坐标 y 向下为正，故向上的分量为负">
                  <span>对框拉力 (Fx, Fy)</span>
                  <b>
                    ({fmt(leg.forceOnFrame.x, 2)}, {fmt(leg.forceOnFrame.y, 2)}) F
                  </b>
                </div>
              )}
              {!analysis.readingsValid && (
                <div className="lock-note">配置出现交叉或重心越界，本段旧平衡读数不得继续使用。</div>
              )}
            </div>
          );
        })}
      </div>

      <h3>墙面支点分到的负担</h3>
      <div className="pivot-cards">
        {analysis.pivots.map((p) => {
          const segs = p.legs.map((id) => analysis.legs[id]);
          return (
            <div className="pivot-card" key={p.key}>
              <div className="pivot-head">
                <span className="pivot-name">{p.label}</span>
                <span className="pivot-coord">
                  ({p.pos.x.toFixed(1)}, {p.pos.y.toFixed(1)}) u
                </span>
              </div>
              <div className="burden-bar" aria-label={`${p.label}竖向负担比例条`}>
                {analysis.readingsValid ? (
                  segs.map((leg) => {
                    const v = leg.verticalBurden ?? 0;
                    const c = leg.id === 'L' ? COLORS.legL : COLORS.legR;
                    return (
                      <div
                        key={leg.id}
                        className="burden-seg"
                        style={{ width: `${Math.max(0, (v / weight) * 100)}%`, background: c }}
                        title={`${leg.id} 段竖向负担 ${fmt(v, 2)} F`}
                      />
                    );
                  })
                ) : (
                  <div className="burden-seg" style={{ width: '100%', background: '#c3cad6' }} />
                )}
              </div>
              <div className="pivot-nums">
                <span>
                  竖向 V = <b>{analysis.readingsValid ? `${fmt(p.vertical, 2)} F` : '—'}</b>
                </span>
                <span>
                  水平 H = <b>{analysis.readingsValid ? `${fmt(p.horizontal, 2)} F` : '—'}</b>
                </span>
                <span>
                  占框重 <b>{analysis.readingsValid && weight > 0 ? `${((p.vertical / weight) * 100).toFixed(0)}%` : '—'}</b>
                </span>
              </div>
              {p.legs.length === 2 && analysis.readingsValid && (
                <div className="burden-legend" style={{ marginTop: 5 }}>
                  <span className="item">
                    <span className="swatch" style={{ width: 10, height: 10, borderRadius: 2, background: COLORS.legL }} />
                    左段贡献 {fmt(analysis.legs.L.verticalBurden, 2)}
                  </span>
                  <span className="item">
                    <span className="swatch" style={{ width: 10, height: 10, borderRadius: 2, background: COLORS.legR }} />
                    右段贡献 {fmt(analysis.legs.R.verticalBurden, 2)}
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="read-row" style={{ marginTop: 10, fontSize: 12.5 }}>
        <span>全墙支点合计（竖向 / 水平）</span>
        <b>
          {analysis.readingsValid
            ? `V= ${fmt(totalVertical, 2)} F（W=${fmt(weight, 1)}） · H= ${fmt(totalHorizontal, 2)} F`
            : '读数已作废'}
        </b>
      </div>
    </section>
  );
}
