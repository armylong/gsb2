import { imageById, ruleMatches, setById, type CandidateSet, type Rule } from '../shared/model';
import { issuesForCandidate, type SetIssueSummary } from '../shared/validate';
import { IMAGE_LIBRARY } from '../shared/model';
import type { CandidateIssue } from '../shared/validate';

interface Props {
  sets: CandidateSet[];
  rules: Rule[];
  summaries: SetIssueSummary[];
  selectedSetId: string;
  onChangeSet: (setId: string, next: CandidateSet) => void;
  onRepair: (issue: CandidateIssue) => void;
  onSelectSet: (setId: string) => void;
  onAddRule: () => void;
}

const KIND_LABEL: Record<string, string> = {
  'duplicate-width': '宽度重复',
  'empty-width': '宽度为空',
  'invalid-width': '宽度无效',
  'missing-image': '缺关联图',
};

export function CandidateEditor({
  sets,
  rules,
  summaries,
  selectedSetId,
  onChangeSet,
  onRepair,
  onSelectSet,
  onAddRule,
}: Props) {
  const activeSet = sets.find((set) => set.id === selectedSetId) ?? sets[0];
  const setIssues = activeSet
    ? summaries.find((summary) => summary.setId === activeSet.id)?.issues ?? []
    : [];
  const usedByRules = rules
    .filter((rule) => rule.enabled && rule.setId === activeSet?.id)
    .map((rule) => rule.label);

  const update = (next: CandidateSet) => onChangeSet(next.id, next);

  const patchCandidate = (key: string, patch: { width?: string; imageId?: string | null }) => {
    if (!activeSet) return;
    update({
      ...activeSet,
      candidates: activeSet.candidates.map((c) => (c.key === key ? { ...c, ...patch } : c)),
    });
  };

  return (
    <section className="panel editor-panel">
      <div className="panel-head">
        <h2>候选组配置</h2>
        <div className="panel-sub">改宽度或换关联图后立即校验；未修正前，下方预览仍保留上一套有效配置</div>
      </div>

      <div className="set-tabs">
        {sets.map((set) => {
          const summary = summaries.find((s) => s.setId === set.id);
          return (
            <button
              key={set.id}
              className={`set-tab ${set.id === activeSet?.id ? 'active' : ''}`}
              onClick={() => onSelectSet(set.id)}
            >
              {set.label}
              {summary && <span className="tab-issue-count">{summary.issues.length}</span>}
            </button>
          );
        })}
      </div>

      {activeSet && (
        <>
          <div className="set-meta">
            <span>
              画幅 <b className="mono">{activeSet.aspect}</b>
            </span>
            <span>
              ratio <b className="mono">{activeSet.ratio}</b>
            </span>
            <span>
              引用规则：{usedByRules.length ? <b>{usedByRules.join('、')}</b> : <span className="muted">无</span>}
            </span>
          </div>

          {setIssues.length > 0 && (
            <div className="issue-list" role="alert">
              <div className="issue-list-head">
                <span className="issue-icon">!</span>
                「{activeSet.label}」有 {setIssues.length} 项需要修正，改正后才会进入预览
              </div>
              {setIssues.map((issue) => (
                <div key={`${issue.candidateKey}-${issue.kind}`} className="issue-row">
                  <span className={`issue-badge kind-${issue.kind}`}>{KIND_LABEL[issue.kind]}</span>
                  <span className="issue-msg">{issue.message}</span>
                  <button className="mini-btn" onClick={() => onRepair(issue)}>
                    纠正此步
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="candidate-table">
            <div className="cand-row cand-head">
              <span>#</span>
              <span>目标宽度 (px)</span>
              <span>关联图片</span>
              <span>实际尺寸</span>
              <span>校验</span>
            </div>
            {activeSet.candidates.map((candidate, index) => {
              const issues = issuesForCandidate(summaries, activeSet.id, candidate.key);
              const asset = imageById(candidate.imageId);
              return (
                <div key={candidate.key} className={`cand-row ${issues.length ? 'has-issue' : ''}`}>
                  <span className="cand-index">{index + 1}</span>
                  <input
                    className="cand-input"
                    value={candidate.width}
                    placeholder="填写宽度"
                    onChange={(e) => patchCandidate(candidate.key, { width: e.target.value })}
                    aria-label={`候选 ${index + 1} 目标宽度`}
                  />
                  <select
                    className="cand-select"
                    value={candidate.imageId ?? ''}
                    onChange={(e) => patchCandidate(candidate.key, { imageId: e.target.value || null })}
                  >
                    <option value="">— 未关联 —</option>
                    {IMAGE_LIBRARY.map((img) => (
                      <option key={img.id} value={img.id}>
                        {img.id} · {img.label}
                      </option>
                    ))}
                  </select>
                  <span className="cand-size mono">{asset ? `${asset.width}×${asset.height}` : '—'}</span>
                  <span className="cand-issues">
                    {issues.length ? (
                      issues.map((issue) => (
                        <span key={issue.kind} className={`issue-badge kind-${issue.kind}`}>
                          {KIND_LABEL[issue.kind]}
                        </span>
                      ))
                    ) : (
                      <span className="ok">✓</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="editor-actions">
            <button
              className="mini-btn"
              onClick={() =>
                update({
                  ...activeSet,
                  candidates: [
                    ...activeSet.candidates,
                    { key: `c${Date.now()}`, width: '', imageId: null },
                  ],
                })
              }
            >
              + 添加候选
            </button>
            <button className="mini-btn" onClick={onAddRule}>
              + 为组添加规则
            </button>
            <button
              className="mini-btn"
              onClick={() => {
                for (const issue of [...setIssues]) onRepair(issue);
              }}
              disabled={setIssues.length === 0}
            >
              一键纠正本组
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export function RuleEditor({
  rules,
  sets,
  onChange,
  onAdd,
  onRemove,
  onMove,
}: {
  rules: Rule[];
  sets: CandidateSet[];
  onChange: (rule: Rule) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
}) {
  return (
    <section className="panel rules-panel">
      <div className="panel-head">
        <h2>裁图规则（source 顺序）</h2>
        <div className="panel-sub">从上到下即为 &lt;source&gt; 顺序；同时命中时，先出现的规则生效</div>
      </div>
      <div className="rule-list">
        {rules.map((rule, index) => {
          const set = setById(sets, rule.setId);
          return (
            <div key={rule.id} className={`rule-card ${rule.enabled ? '' : 'disabled'}`}>
              <div className="rule-card-top">
                <span className="rule-order">#{index + 1}</span>
                <span className="rule-media mono">
                  {rule.mode === 'min'
                    ? `(min-width: ${rule.min}px)`
                    : rule.mode === 'max'
                      ? `(max-width: ${rule.max}px)`
                      : `(min-width: ${rule.min}px) and (max-width: ${rule.max}px)`}
                </span>
                <label className="switch">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    onChange={(e) => onChange({ ...rule, enabled: e.target.checked })}
                  />
                  <span>{rule.enabled ? '启用' : '停用'}</span>
                </label>
              </div>
              <div className="rule-card-body">
                <label className="field">
                  <span>模式</span>
                  <select
                    value={rule.mode}
                    onChange={(e) => onChange({ ...rule, mode: e.target.value as Rule['mode'] })}
                  >
                    <option value="min">≥ 最小宽度</option>
                    <option value="max">≤ 最大宽度</option>
                    <option value="range">区间</option>
                  </select>
                </label>
                {rule.mode !== 'max' && (
                  <label className="field">
                    <span>{rule.mode === 'min' ? '最小宽度' : '区间起'}</span>
                    <input
                      type="number"
                      value={rule.min}
                      onChange={(e) => onChange({ ...rule, min: Number(e.target.value) || 0 })}
                    />
                  </label>
                )}
                {rule.mode !== 'min' && (
                  <label className="field">
                    <span>{rule.mode === 'max' ? '最大宽度' : '区间止'}</span>
                    <input
                      type="number"
                      value={rule.max}
                      onChange={(e) => onChange({ ...rule, max: Number(e.target.value) || 0 })}
                    />
                  </label>
                )}
                <label className="field">
                  <span>使用候选组</span>
                  <select
                    value={rule.setId}
                    onChange={(e) => onChange({ ...rule, setId: e.target.value })}
                  >
                    {sets.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="rule-card-actions">
                  <button className="mini-btn" onClick={() => onMove(rule.id, -1)} disabled={index === 0}>
                    ↑ 上移
                  </button>
                  <button
                    className="mini-btn"
                    onClick={() => onMove(rule.id, 1)}
                    disabled={index === rules.length - 1}
                  >
                    ↓ 下移
                  </button>
                  <button className="mini-btn danger" onClick={() => onRemove(rule.id)}>
                    删除
                  </button>
                </div>
              </div>
              {set && (
                <div className="rule-candidates">
                  {set.candidates.map((candidate) => {
                    const asset = imageById(candidate.imageId);
                    const matches = ruleMatches(rule, window.innerWidth);
                    return (
                      <span key={candidate.key} className={`rule-cand ${matches ? '' : 'muted'}`}>
                        {asset ? `${asset.id} ${asset.width}w` : `${candidate.width || '?'}w · 未关联`}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button className="mini-btn block" onClick={onAdd}>
        + 新增裁图规则
      </button>
    </section>
  );
}

export const RULE_KIND_LABEL = KIND_LABEL;


