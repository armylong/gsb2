import type { ImageAsset, Rule } from '../shared/model';
import { ruleMatches } from '../shared/model';
import type { PreviewReport } from '../shared/previewDocument';
import type { PaneViewport } from './PreviewPane';

export interface ComparisonRow {
  viewport: PaneViewport;
  frameLabel: string;
  report: PreviewReport | null;
  estimated: { asset: ImageAsset; candidateWidth: number } | null;
  matchedRules: Rule[];
  columnPct: number;
  requiredPx: number;
  setLabel: string;
}

export function ComparisonTable({ rows }: { rows: ComparisonRow[] }) {
  return (
    <div className="comparison">
      <div className="comparison-head">
        <h2>并排对照 · 实际选图 vs 手算估算</h2>
        <div className="panel-sub">
          每列都来自对应 iframe 的真实 currentSrc 与 naturalWidth，而不是事前填好的答案表
        </div>
      </div>
      <div
        className="comparison-grid"
        style={{ gridTemplateColumns: `repeat(${rows.length}, minmax(0, 1fr))` }}
      >
        {rows.map((row) => {
          const actual = row.report;
          const actualId = actual?.imageId ?? null;
          const estimatedId = row.estimated?.asset.id ?? null;
          const differs = Boolean(actual?.naturalWidth && estimatedId && actualId !== estimatedId);
          const actualWidth = actual?.realWidth ?? 0;
          const needPx = actual
            ? Math.round(actual.renderedWidth * actual.dpr)
            : Math.round(row.requiredPx);
          return (
            <div key={row.viewport.id} className="comparison-card">
              <div className="comparison-card-head">
                <span className="vp-badge">{row.viewport.id}</span>
                <span className="vp-name">{row.viewport.label}</span>
                <span className="vp-col">{row.frameLabel}</span>
              </div>

              <div className="cmp-block">
                <div className="cmp-label">布局宽度 → 图片实际占宽</div>
                <div className="cmp-values">
                  <span className="mono">
                    {actual ? Math.round(actual.innerWidth) : row.viewport.width} px 布局
                  </span>
                  <span className="arrow">→</span>
                  <span className="mono">
                    {actual
                      ? `${Math.round(actual.slotWidth)} px 占宽`
                      : `≈${Math.round((row.viewport.width - 36) * (row.columnPct / 100))} px 估算`}
                  </span>
                  <span className="cmp-sep">·</span>
                  <span className="mono muted">
                    DPR {actual ? actual.dpr.toFixed(2) : '—'} 需 {needPx} px
                  </span>
                </div>
              </div>

              <div className="cmp-block">
                <div className="cmp-label">浏览器实际选中</div>
                {actual?.naturalWidth ? (
                  <div className="cmp-pick">
                    <span className="pick-id actual">{actualId ?? '?'}</span>
                    <span className="pick-meta mono">
                      {actual.realWidth}×{actual.realHeight} 源图
                    </span>
                    <span className={`pick-ratio ${actualWidth >= needPx ? 'over' : 'ok'}`}>
                      {actualWidth >= needPx ? '≥ 需求' : '低于需求'}
                    </span>
                  </div>
                ) : (
                  <div className="cmp-pick muted">等待 iframe 上报…</div>
                )}
              </div>

              <div className="cmp-block">
                <div className="cmp-label">估算（最小可覆盖档）</div>
                <div className="cmp-pick">
                  <span className={`pick-id ${differs ? 'estimate-diff' : ''}`}>{estimatedId ?? '—'}</span>
                  <span className="pick-meta mono">
                    {row.estimated
                      ? `${row.estimated.asset.width}×${row.estimated.asset.height} 源图`
                      : '无可用候选'}
                  </span>
                </div>
              </div>

              {differs && (
                <div className="cmp-diff">
                  <span className="diff-badge">两边保留</span>
                  <span>
                    浏览器选 <b>{actualId}</b>〔{actual?.realWidth}w〕≠ 估算 <b>{estimatedId}</b>〔
                    {row.estimated?.asset.width}w〕
                  </span>
                </div>
              )}

              <div className="cmp-block">
                <div className="cmp-label">实际生效的裁图规则</div>
                <div className="cmp-rule">
                  {actual?.chosen.kind === 'rule' ? (
                    <span className="rule-chip used">
                      {ruleRank(actual)} {actual.chosen.ruleLabel} → 「{row.setLabel}」{actual.chosen.candidateWidth}w 档
                    </span>
                  ) : actual?.chosen.kind === 'baseline' ? (
                    <span className="rule-chip baseline">
                      无规则命中 · 基准组「{row.setLabel}」{actual.chosen.candidateWidth}w 档
                    </span>
                  ) : actual?.chosen.kind === 'default' ? (
                    <span className="rule-chip default">兜底默认图 {actual.imageId}</span>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </div>
              </div>

              <div className="cmp-block">
                <div className="cmp-label">命中的规则（source 顺序，先命中者生效）</div>
                <div className="cmp-rule-list">
                  {row.matchedRules.length === 0 && <span className="muted">无规则命中</span>}
                  {row.matchedRules.map((rule, index) => {
                    const isUsed = actual?.chosen.ruleId === rule.id;
                    return (
                      <span key={rule.id} className={`rule-pill ${isUsed ? 'used' : ''}`}>
                        #{index + 1} {rule.label}
                        {isUsed ? <em> 生效</em> : <span className="muted"> 被前序规则抢占</span>}
                      </span>
                    );
                  })}
                </div>
              </div>

              <div className="cmp-block cmp-src">
                <div className="cmp-label">currentSrc</div>
                <div className="cmp-src-path mono">{actual?.currentSrc ?? '—'}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="comparison-foot">
        浏览器按 <code>sizes</code> 与 <code>srcset w</code> 描述符自行决定档位；「估算」只是最小可覆盖档位，不一致时两边都保留。
      </div>
    </div>
  );
}

function ruleRank(report: PreviewReport): string {
  const index = report.sourceOrder.findIndex((s) => s.id === report.chosen.ruleId);
  return index >= 0 ? `#${index + 1}` : '—';
}

export function matchedRulesFor(rules: Rule[], width: number | null): Rule[] {
  if (width == null) return [];
  return rules.filter((rule) => rule.enabled && ruleMatches(rule, width));
}
