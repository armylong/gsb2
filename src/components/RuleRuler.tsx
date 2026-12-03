import type { CSSProperties } from 'react';
import { estimatePick, imageById, ruleMatches, type Rule } from '../shared/model';

const MIN_W = 320;
const MAX_W = 2000;

const SERIES: CSSProperties[] = [
  { background: 'var(--series-1)' },
  { background: 'var(--series-2)' },
  { background: 'var(--series-3)' },
  { background: 'var(--series-4)' },
];

function pct(width: number): number {
  return ((Math.min(MAX_W, Math.max(MIN_W, width)) - MIN_W) / (MAX_W - MIN_W)) * 100;
}

interface Props {
  rules: Rule[];
  layoutWidth: number;
  activeRuleId: string | null;
  onScrub: (width: number) => void;
}

export function RuleRuler({ rules, layoutWidth, activeRuleId, onScrub }: Props) {
  const ticks = [320, 480, 640, 800, 1000, 1280, 1440, 1600, 1800, 2000];
  const layoutX = pct(layoutWidth);

  const trackClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    const width = Math.round(MIN_W + ratio * (MAX_W - MIN_W));
    onScrub(width);
  };

  return (
    <div className="ruler">
      <div className="ruler-head">
        <span className="ruler-title">规则覆盖范围</span>
        <span className="ruler-hint">点击/拖动标尺设定布局宽度</span>
      </div>
      <div className="ruler-track" onClick={trackClick}>
        {rules
          .filter((rule) => rule.enabled)
          .map((rule, index) => {
            const left = rule.mode === 'min' ? pct(rule.min) : pct(rule.min || MIN_W);
            const right = rule.mode === 'max' ? pct(rule.max) : 100;
            const w = right - left;
            return (
              <div
                key={rule.id}
                className={`ruler-band ${rule.id === activeRuleId ? 'active' : ''}`}
                style={{
                  left: `${left}%`,
                  width: `${Math.max(w, 0.5)}%`,
                  ...SERIES[index % SERIES.length],
                  top: `${6 + (index % 2) * 8}px`,
                  height: '10px',
                  opacity: rule.id === activeRuleId ? 1 : 0.6,
                }}
                title={`${rule.label} · ${ruleMatches(rule, layoutWidth) ? '当前命中' : '未命中'}`}
              >
                <span className="ruler-band-label" style={{ top: 12 }}>
                  {rule.label}
                </span>
              </div>
            );
          })}
        <div className="ruler-marker" style={{ left: `${layoutX}%` }}>
          <div className="ruler-marker-line" />
        </div>
        {ticks.map((tick) => (
          <div key={tick} className="ruler-tick" style={{ left: `${pct(tick)}%` }}>
            <div className="ruler-tick-line" />
            <span className="ruler-tick-label">{tick}</span>
          </div>
        ))}
      </div>
      <div className="ruler-readout">
        <span>
          布局宽度 <b className="mono">{Math.round(layoutWidth)} px</b>
        </span>
        {rules
          .filter((rule) => rule.enabled)
          .map((rule) => (
            <span key={rule.id} className={ruleMatches(rule, layoutWidth) ? 'hit' : 'miss'}>
              {ruleMatches(rule, layoutWidth) ? '●' : '○'} {rule.label}
            </span>
          ))}
      </div>
    </div>
  );
}

export function DprStrip({
  layoutWidth,
  columnPct,
  dpr,
  sets,
}: {
  layoutWidth: number;
  columnPct: number;
  dpr: number;
  sets: import('../shared/model').CandidateSet[];
}) {
  const set = sets.find((s) => s.id === 'same');
  return (
    <div className="dpr-strip">
      <div className="dpr-title">
        不同像素密度建议（所需图宽 = 占栏宽 × DPR，当前选 DPR {dpr}）
      </div>
      <div className="dpr-items">
        {[1, 2, 3].map((d) => {
          const px = Math.round(((layoutWidth - 36) * columnPct / 100) * d);
          const id = set ? estimateId(set, px) : '—';
          const asset = imageById(id === '—' ? null : id);
          return (
            <div key={d} className={`dpr-item ${d === dpr ? 'current' : ''} ${asset ? '' : 'empty'}`}>
              <span className="dpr-x">DPR {d}</span>
              <span className="dpr-id">{id}</span>
              <span className="dpr-label">{asset ? `${asset.width}w · 需 ${px}px` : '无候选可覆盖'}</span>
            </div>
          );
        })}
      </div>
      <div className="dpr-note">同画幅组档位：A1 480 · A2 720 · A3 1080 · A4 1440 · A5 2160</div>
    </div>
  );
}

function estimateId(set: import('../shared/model').CandidateSet, required: number): string {
  const pick = estimatePick(set.candidates, required);
  return pick?.asset.id ?? '—';
}

