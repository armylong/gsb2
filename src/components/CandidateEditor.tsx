import { IMAGE_LIBRARY, imageById, type CandidateSet, type Rule } from '../shared/model';import { issuesForCandidate, type CandidateIssue, type SetIssueSummary } from '../shared/validate';

const KIND_LABEL: Record<string, string> = {
  'duplicate-width': '宽度重复',
  'empty-width': '宽度为空',
  'invalid-width': '宽度无效',
  'missing-image': '缺关联图',
};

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
    ? (summaries.find((summary) => summary.setId === activeSet.id)?.issues ?? [])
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
              引用规则：
              {usedByRules.length ? <b>{usedByRules.join('、')}</b> : <span className="muted">无</span>}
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
                  candidates: [...activeSet.candidates, { key: `c${Date.now()}`, width: '', imageId: null }],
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
