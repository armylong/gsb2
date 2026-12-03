import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_IMAGE_ID,
  DEFAULT_RULES,
  DEFAULT_SETS,
  IMAGE_LIBRARY,
  estimatePick,
  imageById,
  ruleMatches,
  setById,
  slotWidthFor,
  type Candidate,
  type CandidateSet,
  type Rule,
} from './shared/model';
import { setsFingerprint, validateSets, type CandidateIssue } from './shared/validate';
import type { PreviewDocConfig, PreviewReport } from './shared/previewDocument';
import { PreviewPane } from './components/PreviewPane';
import { CandidateEditor, RuleEditor } from './components/RuleEditor';
import { PaneToolbar, type PaneViewport } from './components/PaneToolbar';
import { ComparisonTable, matchedRulesFor, type ComparisonRow } from './components/ComparisonTable';
import { RuleRuler, DprStrip } from './components/RuleRuler';

// Scenario 1: a wide browser where the picture only fills half the column.
const HALF_COLUMN: PaneViewport[] = [
  { id: 'P1', label: '桌面宽屏 · 半栏', width: 1500, columnPct: 50, frameRatio: 1.6, frameLabel: '16:10 同画幅' },
  { id: 'P2', label: '窄屏 · 全栏', width: 760, columnPct: 100, frameRatio: 0.6667, frameLabel: '2:3 竖裁' },
];

// Scenario 2: straddle the 860px portrait/landscape boundary (860 vs 861).
const BOUNDARY: PaneViewport[] = [
  { id: 'L', label: '边界左 · 860px', width: 860, columnPct: 100, frameRatio: 0.6667, frameLabel: '2:3 竖裁' },
  { id: 'R', label: '边界右 · 861px', width: 861, columnPct: 100, frameRatio: 0.6667, frameLabel: '2:3 竖裁' },
];

const GROUP_OF_SET: Record<string, 'same' | 'land' | 'port'> = {
  same: 'same',
  land: 'land',
  port: 'port',
};

function cloneSets(sets: CandidateSet[]): CandidateSet[] {
  return sets.map((set) => ({ ...set, candidates: set.candidates.map((c) => ({ ...c })) }));
}

export default function App() {
  const [sets, setSets] = useState<CandidateSet[]>(() => cloneSets(DEFAULT_SETS));
  const [rules, setRules] = useState<Rule[]>(() => DEFAULT_RULES.map((r) => ({ ...r })));
  const [baseSetId, setBaseSetId] = useState('same');
  const [defaultImageId, setDefaultImageId] = useState(DEFAULT_IMAGE_ID);
  const [fallbackMode, setFallbackMode] = useState<'baseline' | 'default'>('baseline');

  const [viewports, setViewports] = useState<PaneViewport[]>(HALF_COLUMN.map((v) => ({ ...v })));
  const [dpr, setDpr] = useState(() =>
    typeof window !== 'undefined'
      ? Math.min(3, Math.max(1, Math.round(window.devicePixelRatio || 1)))
      : 1,
  );
  const [scenario, setScenario] = useState<'half' | 'boundary'>('half');

  const [selectedSetId, setSelectedSetId] = useState('same');
  const [reports, setReports] = useState<Record<string, PreviewReport | null>>({});

  // Only fully valid candidate sets reach the preview. While the draft is
  // invalid the preview keeps rendering the last applied set.
  const [appliedSets, setAppliedSets] = useState<CandidateSet[]>(() => cloneSets(DEFAULT_SETS));
  const [revision, setRevision] = useState(1);
  const [round, setRound] = useState(1);
  const [history, setHistory] = useState<{ revision: number; at: string; issues: number }[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const summaries = useMemo(() => validateSets(sets), [sets]);
  const appliedSummaries = useMemo(() => validateSets(appliedSets), [appliedSets]);
  const dirty = useMemo(
    () => setsFingerprint(sets) !== setsFingerprint(appliedSets),
    [sets, appliedSets],
  );
  const blocked = summaries.length > 0;

  const flash = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast((current) => (current === message ? null : current)), 3000);
  }, []);

  const applySets = useCallback(() => {
    const issues = validateSets(sets);
    if (issues.length > 0) {
      flash('仍有未修正项，预览保持上一套有效配置');
      return;
    }
    setAppliedSets(cloneSets(sets));
    setRevision((r) => r + 1);
    setHistory((prev) =>
      [
        {
          revision: revision + 1,
          at: new Date().toLocaleTimeString('zh-CN'),
          issues: issues.length,
        },
        ...prev,
      ].slice(0, 8),
    );
    flash(`已应用第 ${revision + 1} 版候选配置`);
  }, [sets, revision, flash]);

  const bumpRules = useCallback(() => setRevision((r) => r + 1), []);

  const updateSet = useCallback((setId: string, next: CandidateSet) => {
    setSets((prev) => prev.map((set) => (set.id === setId ? next : set)));
  }, []);

  const addRule = useCallback(
    (setId: string) => {
      setRules((prev) => [
        ...prev,
        {
          id: `rule-${Date.now()}`,
          label: `新规则 ${prev.length + 1}`,
          enabled: true,
          mode: 'range',
          min: 900,
          max: 1200,
          setId,
        },
      ]);
      bumpRules();
    },
    [bumpRules],
  );

  const repair = useCallback((issue: CandidateIssue) => {
    setSets((prev) =>
      prev.map((set) => {
        if (set.id !== issue.setId) return set;
        let candidates: Candidate[] = set.candidates.slice();
        if (issue.kind === 'missing-image') {
          const taken = new Set(candidates.map((c) => c.imageId));
          // Prefer an unused image from the same group so the ratio still fits.
          const group = GROUP_OF_SET[set.id] ?? 'same';
          const free =
            IMAGE_LIBRARY.find((img) => !taken.has(img.id) && img.group === group) ??
            IMAGE_LIBRARY.find((img) => !taken.has(img.id));
          candidates = candidates.map((c) =>
            c.key === issue.candidateKey ? { ...c, imageId: free?.id ?? c.imageId } : c,
          );
        } else if (issue.kind === 'empty-width' || issue.kind === 'invalid-width') {
          const used = new Set(
            candidates
              .filter((c) => c.key !== issue.candidateKey)
              .map((c) => Number(c.width))
              .filter((w) => Number.isFinite(w) && w > 0),
          );
          let width = 480;
          while (used.has(width)) width += 40;
          candidates = candidates.map((c) =>
            c.key === issue.candidateKey ? { ...c, width: String(width) } : c,
          );
        } else {
          const target = candidates.find((c) => c.key === issue.candidateKey);
          if (target) {
            const others = new Set(
              candidates
                .filter((c) => c.key !== target.key)
                .map((c) => Number(c.width))
                .filter((w) => Number.isFinite(w) && w > 0),
            );
            let width = Number(target.width) || 480;
            while (others.has(width)) width += 1;
            candidates = candidates.map((c) =>
              c.key === target.key ? { ...c, width: String(width) } : c,
            );
          }
        }
        return { ...set, candidates };
      }),
    );
  }, []);

  const sameSet = setById(appliedSets, 'same');
  const primaryVp = viewports[0]!;
  const primarySlot = Math.round(slotWidthFor(primaryVp.width, primaryVp.columnPct));
  const requiredPx = Math.round(primarySlot * dpr);
  const estimate = sameSet ? estimatePick(sameSet.candidates, requiredPx) : null;

  const config = useMemo(
    () => ({
      revision,
      round,
      sets: appliedSets,
      rules,
      baseSetId,
      defaultImageId,
      fallbackMode,
      columnPct: primaryVp.columnPct,
      frameRatio: primaryVp.frameRatio,
      frameLabel: primaryVp.frameLabel,
    }),
    [revision, round, appliedSets, rules, baseSetId, defaultImageId, fallbackMode, primaryVp],
  );

  const paneConfig = useCallback(
    (vp: PaneViewport): PreviewDocConfig => ({
      ...config,
      columnPct: vp.columnPct,
      frameRatio: vp.frameRatio,
      frameLabel: vp.frameLabel,
    }),
    [config],
  );

  const handleReport = useCallback((report: PreviewReport) => {
    setReports((prev) => ({ ...prev, [report.paneId]: report }));
  }, []);

  const restartRound = () => {
    setRound((r) => r + 1);
    setReports({});
    setBusy(true);
    flash(`开始第 ${round + 1} 轮加载 · 旧结果已清空，等待 iframe 重新请求`);
  };
  useEffect(() => {
    if (!busy) return;
    const id = window.setTimeout(() => setBusy(false), 1700);
    return () => window.clearTimeout(id);
  }, [busy]);

  const switchScenario = (next: 'half' | 'boundary') => {
    setScenario(next);
    setViewports((next === 'half' ? HALF_COLUMN : BOUNDARY).map((v) => ({ ...v })));
    setReports({});
    flash(next === 'half' ? '场景：浏览器够宽，图只占半栏' : '场景：横竖裁切换边界（860 / 861 px）');
  };

  const nudgePrimary = (delta: number) => {
    setViewports((prev) => {
      const width = Math.min(2000, Math.max(320, prev[0]!.width + delta));
      return prev.map((vp, i) => (i === 0 ? { ...vp, width } : vp));
    });
  };

  const comparisonRows: ComparisonRow[] = viewports.map((vp) => {
    const report = reports[vp.id] ?? null;
    const chosenSetId = report?.chosen.setId ?? null;
    const chosenSet = chosenSetId ? setById(appliedSets, chosenSetId) : null;
    const required = Math.round(slotWidthFor(vp.width, vp.columnPct) * dpr);
    const estimated = chosenSet ? estimatePick(chosenSet.candidates, required) : null;
    return {
      viewport: vp,
      frameLabel: vp.frameLabel,
      report,
      estimated: estimated
        ? { asset: estimated.asset, candidateWidth: Number(estimated.candidate.width) }
        : null,
      matchedRules: matchedRulesFor(rules, report?.innerWidth ?? vp.width),
      columnPct: vp.columnPct,
      requiredPx: required,
      setLabel: chosenSet?.label ?? '—',
    };
  });

  const activeRuleId = reports[viewports[0]?.id ?? '']?.chosen.ruleId ?? null;

  const estimateIdFor = (setId: string, slotPx: number, density: number): string => {
    const set = appliedSets.find((s) => s.id === setId);
    if (!set) return '—';
    return estimatePick(set.candidates, Math.round(slotPx * density))?.asset.id ?? '—';
  };
  const totalIssues = summaries.reduce((n, s) => n + s.issues.length, 0);

  return (
    <div className="app">
      <header className="masthead">
        <div className="masthead-left">
          <div className="logo">▦</div>
          <div>
            <h1>响应式选图试验台</h1>
            <p>真实 &lt;picture&gt; / srcset 选图 · 浏览器实际命中 vs 手算估算 · 窄屏 / 高清屏裁图规则</p>
          </div>
        </div>
        <div className="masthead-actions">
          <span className={`status-pill ${dirty ? 'dirty' : 'clean'}`}>
            <span className="status-dot" />
            {dirty ? '有未应用改动' : '预览与配置一致'}
          </span>
          <button className="secondary-btn" onClick={restartRound} disabled={busy}>
            ↻ 重新开始一轮加载
          </button>
          <button className="primary-btn" onClick={applySets} disabled={blocked || !dirty}>
            {blocked ? `校验未通过（${totalIssues} 项）` : `应用配置 → 第 ${revision + 1} 版`}
          </button>
        </div>
      </header>

      {toast && <div className="toast">{toast}</div>}

      <section className="previews-section">
        <PaneToolbar viewports={viewports} onViewportsChange={setViewports} />
        <div className="scenario-bar">
          <button
            className={`scenario-chip ${scenario === 'half' ? 'active' : ''}`}
            onClick={() => switchScenario('half')}
          >
            场景 A · 浏览器够宽，图只占半栏
          </button>
          <button
            className={`scenario-chip ${scenario === 'boundary' ? 'active' : ''}`}
            onClick={() => switchScenario('boundary')}
          >
            场景 B · 横竖裁切换边界
          </button>
          <div className="scenario-steps">
            <button className="mini-btn" onClick={() => nudgePrimary(-1)}>
              −1 px
            </button>
            <button className="mini-btn" onClick={() => nudgePrimary(1)}>
              +1 px
            </button>
            <span className="muted">微调左侧布局宽度，推过规则边界</span>
          </div>
        </div>

        <div className="previews">
          {viewports.map((vp) => (
            <PreviewPane
              key={vp.id}
              viewport={{ id: vp.id, label: vp.label, width: vp.width }}
              config={paneConfig(vp)}
              columnPct={vp.columnPct}
              onReport={handleReport}
              height={400}
            />
          ))}
        </div>
      </section>

      <div className="lab-grid">
        <div className="lab-col">
          <section className="panel ruler-panel">
            <RuleRuler
              rules={rules}
              layoutWidth={primaryVp.width}
              activeRuleId={activeRuleId}
              onScrub={(width) =>
                setViewports((prev) => prev.map((vp, i) => (i === 0 ? { ...vp, width } : vp)))
              }
            />
            <div className="dpr-block">
              <div className="dpr-head">
                <span>像素密度</span>
                <div className="dpr-pills">
                  {[1, 2, 3].map((d) => (
                    <button
                      key={d}
                      className={`chip-btn ${dpr === d ? 'active' : ''}`}
                      onClick={() => setDpr(d)}
                    >
                      DPR {d}
                    </button>
                  ))}
                </div>
                <span className="muted dpr-auto">
                  本机检测 {typeof window !== 'undefined' ? (window.devicePixelRatio || 1).toFixed(2) : '1.00'}
                </span>
              </div>
              <div className="dpr-math mono">
                {primaryVp.width} px 布局 · 图占 {primarySlot} px · ×{dpr} DPR → 需 {requiredPx} px 图
              </div>
              <div className="dpr-result">
                <span className="dpr-result-label">同画幅组建议</span>
                <span className="dpr-result-id">{estimate?.asset.id ?? '—'}</span>
                <span className="mono">
                  {estimate ? `${estimate.asset.width}×${estimate.asset.height}` : '无候选'}
                </span>
                <span className="dpr-result-note">最小可覆盖所需图宽的档位</span>
              </div>
              <DprStrip
                layoutWidth={primaryVp.width}
                columnPct={primaryVp.columnPct}
                dpr={dpr}
                sets={appliedSets}
              />
            </div>
          </section>

          <CandidateEditor
            sets={sets}
            rules={rules}
            summaries={summaries}
            selectedSetId={selectedSetId}
            onChangeSet={updateSet}
            onRepair={repair}
            onSelectSet={setSelectedSetId}
            onAddRule={() => addRule(selectedSetId)}
          />
        </div>

        <div className="lab-col">
          <section className="panel rule-preview-panel">
            <div className="panel-head">
              <h2>规则顺序速览</h2>
              <div className="panel-sub">按 &lt;source&gt; 顺序；上下移动规则，小图立刻换成对应裁图</div>
            </div>
            <div className="rule-thumbs">
              {rules
                .filter((rule) => rule.enabled)
                .map((rule, index) => {
                  const set = setById(appliedSets, rule.setId);
                  const hit = ruleMatches(rule, primaryVp.width);
                  const pick = set
                    ? estimatePick(set.candidates, Math.round(slotWidthFor(primaryVp.width, primaryVp.columnPct) * dpr))
                    : null;
                  return (
                    <div key={rule.id} className={`rule-thumb ${hit ? 'hit' : ''}`}>
                      <div className="rule-thumb-order">source #{index + 1}</div>
                      <div className="rule-thumb-media mono">
                        {rule.mode === 'min'
                          ? `≥${rule.min}`
                          : rule.mode === 'max'
                            ? `≤${rule.max}`
                            : `${rule.min}–${rule.max}`}
                      </div>
                      <div className={`rule-thumb-frame ratio-${set?.id ?? 'none'}`}>
                        {pick ? (
                          <img src={`/images/${pick.asset.file}`} alt={pick.asset.id} />
                        ) : (
                          <span className="muted">无图</span>
                        )}
                        {hit && <span className="rule-thumb-hit">命中</span>}
                      </div>
                      <div className="rule-thumb-meta">
                        <span>{pick?.asset.id ?? '—'}</span>
                        <span className={rule.id === activeRuleId ? 'thumb-active' : 'muted'}>
                          {rule.id === activeRuleId ? '实际生效' : ''}
                        </span>
                      </div>
                    </div>
                  );
                })}
            </div>
            <div className="rule-thumbs-foot">
              当前布局宽 {primaryVp.width}px / 图宽 {primarySlot}px / DPR {dpr}。命中的规则里，浏览器只采用排在最前的那条。
            </div>
          </section>

          <RuleEditor
            rules={rules}
            sets={appliedSets}
            onChange={(next) => {
              setRules((prev) => prev.map((rule) => (rule.id === next.id ? next : rule)));
              bumpRules();
            }}
            onAdd={() => addRule(selectedSetId)}
            onRemove={(id) => {
              setRules((prev) => prev.filter((rule) => rule.id !== id));
              bumpRules();
            }}
            onMove={(id, dir) => {
              setRules((prev) => {
                const index = prev.findIndex((rule) => rule.id === id);
                const target = index + dir;
                if (index < 0 || target < 0 || target >= prev.length) return prev;
                const copy = prev.slice();
                [copy[index], copy[target]] = [copy[target], copy[index]];
                return copy;
              });
              bumpRules();
            }}
          />

          <section className="panel fallback-panel">
            <div className="panel-head">
              <h2>兜底与基准</h2>
              <div className="panel-sub">无规则命中时看浏览器最终取了哪张；默认图始终可兜底</div>
            </div>
            <div className="fallback-grid">
              <label className="field">
                <span>基准候选组（无规则命中时生效）</span>
                <select
                  value={baseSetId}
                  onChange={(e) => {
                    setBaseSetId(e.target.value);
                    bumpRules();
                  }}
                >
                  {appliedSets.map((set) => (
                    <option key={set.id} value={set.id}>
                      {set.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>兜底默认图</span>
                <select
                  value={defaultImageId}
                  onChange={(e) => {
                    setDefaultImageId(e.target.value);
                    bumpRules();
                  }}
                >
                  {IMAGE_LIBRARY.map((img) => (
                    <option key={img.id} value={img.id}>
                      {img.id} · {img.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>基准组生效方式</span>
                <select
                  value={fallbackMode}
                  onChange={(e) => {
                    setFallbackMode(e.target.value as 'baseline' | 'default');
                    bumpRules();
                  }}
                >
                  <option value="baseline">基准组 srcset（推荐）</option>
                  <option value="default">仅默认图 src</option>
                </select>
              </label>
            </div>
            <div className="fallback-note">
              默认图 {defaultImageId}（{imageById(defaultImageId)?.width}×{imageById(defaultImageId)?.height}）挂在
              <code>&lt;img src&gt;</code> 上；即使所有规则都不命中也能显示。
            </div>
          </section>

          <section className="panel scenario-panel">
            <div className="panel-head">
              <h2>本次核对要点</h2>
              <div className="panel-sub">用下方对照表逐项核对</div>
            </div>
            <div className="check-list">
              <div className="check-row">
                <b>场景 A</b>
                <span>
                  1500px 布局但图只占半栏 ≈ {Math.round(slotWidthFor(1500, 50))}px；DPR 1 需约{' '}
                  {Math.round(slotWidthFor(1500, 50))}px → 估算{' '}
                  {estimateIdFor('same', slotWidthFor(1500, 50), 1)}；DPR 2 需约{' '}
                  {Math.round(slotWidthFor(1500, 50) * 2)}px → 估算 {estimateIdFor('same', slotWidthFor(1500, 50), 2)}
                  。布局宽度不变而 DPR 变高时，浏览器应自动跳到更大档。
                </span>
              </div>
              <div className="check-row">
                <b>场景 B</b>
                <span>
                  竖裁 860px 与 861px 两栏：861px 越过 <code>≤860</code> 边界，浏览器应改用横图组，看对照表里的规则编号互换。
                </span>
              </div>
              <div className="check-row">
                <b>兜底</b>
                <span>
                  把两条规则都停用后重新开始一轮加载，实际选图应落到基准组
                  {fallbackMode === 'baseline' ? `（${baseSetId} 的 srcset）` : '（默认图 src）'}。
                </span>
              </div>
            </div>
          </section>

          <section className="panel history-panel">
            <div className="panel-head">
              <h2>应用记录</h2>
              <div className="panel-sub">每次应用配置记录时间与校验结果</div>
            </div>
            <div className="history-list">
              {history.length === 0 && <div className="muted">还没有应用过改动</div>}
              {history.map((entry) => (
                <div key={entry.revision} className="history-row">
                  <span className="mono">v{entry.revision}</span>
                  <span>{entry.at}</span>
                  <span className={entry.issues ? 'bad' : 'ok'}>
                    {entry.issues ? `${entry.issues} 项问题` : '通过校验'}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>

      <ComparisonTable rows={comparisonRows} />

      <footer className="app-foot">
        <span>图库 {IMAGE_LIBRARY.length} 张 · 每张都烧录了编号与实际像素尺寸，可肉眼核对所选档位</span>
        <span className="mono">
          revision {revision} · round {round} · 已应用配置{appliedSummaries.length ? '未通过校验' : '已通过校验'}
        </span>
      </footer>
    </div>
  );
}
